//! What a rollback of the hub's databases undid, put right as the hub
//! starts again. When an update fails, the watchdog puts the databases back
//! to the copy made before it and keeps the failed run's aside
//! (`<data>/backups/failed-*`): what was written in between, and answered as
//! done, is in those alone. Two things follow for `record.db`:
//!
//! - a board seq given out in between would be given again, to a message of
//!   another thread, and a reply to the lost one would land there. Each
//!   board goes on past the last seq the failed run gave
//!   (`SqliteStore::advance_board_seq_floors`);
//! - a thread that wrote in between goes on as if it had. Each is told once
//!   what is gone.
//!
//! The kept databases are found and opened by [`failed_folders_for`] and
//! [`open_failed_sqlite`], whichever of them is asked about. What a rollback
//! undid of sandbox jobs is `Jobs::sweep`'s to put right, from notes kept
//! outside the databases: a thread it tells of one is not told of it here
//! too ([`swept_jobs`]).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};

use pill_proto::command::ThreadText;
use pill_proto::wire::HubRestored;
use pill_proto::{Actor, Command, Millis, Project, ProjectId, ProjectState, Thread, ThreadId, ThreadState};
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use crate::record::Record;

/// The most events of a failed run looked at, newest first.
const EVENTS_MOST: usize = 100_000;
/// The most writes one notice names; the rest are counted.
const NAMED_MOST: usize = 20;
/// The most bytes of a notice its list of writes takes.
const LIST_BYTES: usize = 1_200;
/// The most lost board numbers a notice names as given again.
const REISSUED_MOST: usize = 10;
/// The longest one name in a notice (a wiki page's, a channel's) runs, in
/// chars.
const NAME_CHARS: usize = 80;

/// Why a kept database could not be read. `passing`: it may be at the next
/// start (a lock, a failed read), so what depends on it is not given up.
#[derive(Debug)]
pub(crate) struct Unread {
    pub why: String,
    pub passing: bool,
}

impl Unread {
    fn lasting(why: String) -> Unread {
        Unread { why, passing: false }
    }

    fn sql(path: &Path, err: &rusqlite::Error) -> Unread {
        use rusqlite::ErrorCode::*;
        let passing = matches!(err.sqlite_error_code(), Some(DatabaseBusy | DatabaseLocked | SystemIoFailure | CannotOpen | PermissionDenied | ReadOnly | OutOfMemory | DiskFull));
        Unread { why: format!("{}: {err}", path.display()), passing }
    }

    fn io(path: &Path, err: &std::io::Error) -> Unread {
        Unread { why: format!("{}: {err}", path.display()), passing: err.kind() != std::io::ErrorKind::NotFound }
    }
}

/// The folders the rollback `rollback_id` moved the failed run's databases
/// to, oldest first, as `<data>/upgrade/last.json` names them
/// ([`pill_watchdog::rollback_last`]): several where it was cut short and
/// resumed. Only those still there. An error where that file is missing or
/// is of another update.
pub(crate) fn failed_folders_for(data: &Path, rollback_id: &str) -> Result<Vec<PathBuf>, Unread> {
    let path = data.join("upgrade").join("last.json");
    let bytes = std::fs::read(&path).map_err(|err| Unread::io(&path, &err))?;
    let last: Value = serde_json::from_slice(&bytes).map_err(|err| Unread::lasting(format!("{}: {err}", path.display())))?;
    if last["result"] != "rolled_back" || last["rollback_id"].as_str() != Some(rollback_id) {
        return Err(Unread::lasting(format!("{} is not of rollback {rollback_id}", path.display())));
    }
    let kept: Vec<&Value> = match last["kept_folders"].as_array() {
        Some(folders) => folders.iter().collect(),
        // As a watchdog before `kept_folders` said it.
        None => vec![&last["kept"]],
    };
    Ok(kept.into_iter().filter_map(Value::as_str).map(PathBuf::from).filter(|dir| dir.is_dir()).collect())
}

/// Opens a kept database to read it as the failed run left it, its log
/// included and never folded in, at whatever schema version it is: never
/// `SqliteStore::open`, which refuses a newer one and brings an older one
/// up. Opened to write where it can be, though nothing is written: only such
/// a connection reads a log with no index beside it, or plays back the
/// journal of a write cut off (as `SqliteStore::holds_workspace`).
pub(crate) fn open_failed_sqlite(path: &Path) -> rusqlite::Result<Connection> {
    use rusqlite::{config::DbConfig, ErrorCode, OpenFlags};
    let open = |access: OpenFlags| -> rusqlite::Result<Connection> {
        let conn = Connection::open_with_flags(path, access | OpenFlags::SQLITE_OPEN_NO_MUTEX | OpenFlags::SQLITE_OPEN_URI)?;
        conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
        conn.execute_batch("PRAGMA query_only = ON; PRAGMA busy_timeout = 5000;")?;
        // Opening reads nothing: what is wrong with the file is said here.
        conn.query_row("SELECT COUNT(*) FROM sqlite_master", [], |row| row.get::<_, i64>(0))?;
        Ok(conn)
    };
    match open(OpenFlags::SQLITE_OPEN_READ_WRITE) {
        Err(err) if matches!(err.sqlite_error_code(), Some(ErrorCode::CannotOpen | ErrorCode::ReadOnly | ErrorCode::PermissionDenied)) => open(OpenFlags::SQLITE_OPEN_READ_ONLY),
        opened => opened,
    }
}

/// One write of a thread's the rollback undid.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Lost {
    /// The command that made it: one may append several events.
    cause: Option<String>,
    kind: String,
    /// What it wrote, as a notice names it.
    what: String,
    /// How far it is from the point of its command ([`aside`]).
    aside: u8,
    /// Not named: a mark ([`quiet`]), or told by another ([`swept_jobs`]).
    /// Kept for what its command did beside it.
    quiet: bool,
    /// The board message it is of, by its board and seq.
    post: Option<(ProjectId, u64)>,
}

impl Lost {
    fn of(cause: Option<String>, kind: String, row_id: &str, detail: &Value) -> Lost {
        let seq = seq_of(&kind, detail);
        let post = seq.and_then(|seq| Some((ProjectId::parse(detail["project"].as_str()?).ok()?, seq)));
        Lost { what: named(&kind, row_id, detail), aside: aside(&kind, detail), quiet: quiet(&kind), cause, kind, post }
    }
}

/// What the kept `record.db`s of a rollback hold that the record does not.
#[derive(Debug, Default)]
struct Undone {
    /// The last seq each project's board had given.
    floors: BTreeMap<ProjectId, u64>,
    /// What each thread wrote, oldest first.
    writes: BTreeMap<ThreadId, Vec<Lost>>,
    /// The board messages posted, whoever by: their seqs may have been given
    /// again before the boards were moved past them.
    posted: HashSet<(ProjectId, u64)>,
    /// More was undone than was looked at ([`EVENTS_MOST`]).
    cut: bool,
    /// What could not be read.
    unread: Vec<Unread>,
}

/// The sandbox jobs `Jobs::sweep` tells a thread of after `restore`, each
/// with that thread: by the notes it goes by, and as it does
/// (`Jobs::undone_jobs`). The journal's only where the copy's time is known.
/// Notes that cannot be read name none: a thread told twice of a job is
/// better than one never told.
fn swept_jobs(data: &Path, restore: &HubRestored) -> HashSet<(String, String)> {
    let unread = |err: String| eprintln!("pill-hub: the notes of sandbox jobs could not be read, so those rollback {} undid are told of with the rest: {err}", restore.id);
    let journaled = crate::sandboxes::JobRollbackJournal::new(data.join("sandbox-job-journal.json")).jobs().map_err(unread).unwrap_or_default();
    let running = crate::sandboxes::ActiveJobs::new(data.join("sandbox-active-jobs.json")).try_all().map_err(unread).unwrap_or_default();
    let mut swept: HashSet<(String, String)> = running
        .into_iter()
        .filter_map(|job| {
            let wakes = job.notify_thread.or_else(|| journaled.get(&job.job)?.notify_thread.clone())?;
            Some((job.job, wakes))
        })
        .collect();
    if restore.copy_at > 0 {
        swept.extend(journaled.into_values().filter_map(|job| Some((job.job, job.notify_thread?))));
    }
    swept
}

/// Reads what `restore` undid of the record at `live`, as it was put back:
/// from every kept copy of it, whatever can be. The boards' seqs alone
/// unless `want_writes`.
fn inspect_failed_records(data: &Path, live: &Path, restore: &HubRestored, want_writes: bool) -> Undone {
    let rollback_id = &restore.id;
    let mut undone = Undone::default();
    let folders = match failed_folders_for(data, rollback_id) {
        Ok(folders) => folders,
        Err(err) => {
            undone.unread.push(err);
            return undone;
        }
    };
    let name = live.file_name().unwrap_or_else(|| "record.db".as_ref());
    let swept = want_writes.then(|| swept_jobs(data, restore));
    let mut found = false;
    for path in folders.iter().map(|dir| dir.join(name)).filter(|path| path.is_file()) {
        found = true;
        if let Err(err) = inspect_one(&path, live, swept.as_ref(), &mut undone) {
            undone.unread.push(Unread::sql(&path, &err));
        }
    }
    // A rollback cut short between the two left them apart, and the log is
    // read only beside its database.
    let log = format!("{}-wal", name.to_string_lossy());
    if folders.iter().any(|dir| dir.join(&log).is_file() && !dir.join(name).is_file()) {
        undone.unread.push(Unread::lasting(format!("the log of {} was kept apart from it, so a board seq given in that log alone may be given again", name.to_string_lossy())));
    }
    if !found {
        undone.unread.push(Unread::lasting(format!("no {} was kept of rollback {rollback_id}", name.to_string_lossy())));
    }
    undone
}

/// Reads one kept copy. `swept`: the sandbox jobs left to the sweep; none
/// where only the boards' seqs are asked for.
fn inspect_one(path: &Path, live: &Path, swept: Option<&HashSet<(String, String)>>, undone: &mut Undone) -> rusqlite::Result<()> {
    let conn = open_failed_sqlite(path)?;
    // The floors first: they matter whatever becomes of the rest. A record
    // rolled back once before holds one past its newest message.
    let floored = conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'board_seq_floor'")?.exists([])?;
    let sources = ["SELECT project, MAX(seq) FROM r_board_post WHERE project IS NOT NULL AND seq IS NOT NULL GROUP BY project", "SELECT project, seq FROM board_seq_floor"];
    for sql in &sources[..if floored { 2 } else { 1 }] {
        let mut stmt = conn.prepare(sql)?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let (Ok(project), seq) = (ProjectId::parse(&row.get::<_, String>(0)?), row.get::<_, i64>(1)?) else { continue };
            let floor = undone.floors.entry(project).or_default();
            *floor = (*floor).max(seq.max(0) as u64);
        }
    }
    let Some(swept) = swept else { return Ok(()) };
    // What was written after the copy, newest first, down to the last event
    // the record has too. Found so, never by the revision the record opened
    // at: revisions are given again after a rollback, and the record may
    // have been written since (a start cut short, or a run of a build
    // before this one).
    let record = open_failed_sqlite(live)?;
    let mut shared = record.prepare("SELECT 1 FROM events WHERE seq = ?1 AND rev = ?2 AND at = ?3 AND kind = ?4 AND row_id = ?5")?;
    let mut stmt = conn.prepare("SELECT seq, rev, at, kind, row_id, actor, cause, detail FROM events ORDER BY seq DESC")?;
    let mut rows = stmt.query([])?;
    let mut newest_first: BTreeMap<ThreadId, Vec<Lost>> = BTreeMap::new();
    let mut looked = 0;
    // What the queue let in, each by its command: met before the
    // `resource.taken` that came with it, as the newest are read first.
    let mut let_in: HashSet<(Option<String>, String, String)> = HashSet::new();
    while let Some(row) = rows.next()? {
        let (kind, row_id): (String, String) = (row.get(3)?, row.get(4)?);
        if shared.query_row(rusqlite::params![row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?, kind, row_id], |_| Ok(())).optional()?.is_some() {
            break;
        }
        if looked == EVENTS_MOST {
            undone.cut = true;
            break;
        }
        looked += 1;
        let detail: Value = serde_json::from_str(&row.get::<_, String>(7)?).unwrap_or_default();
        let mut lost = Lost::of(row.get(6)?, kind, &row_id, &detail);
        // Room somebody made (a resource given back, a wait moved to one with
        // room) lets the next in line in, written under their name: the
        // waiter's, not theirs. Told by the queue's word on it, never by who
        // takes it: a thread may take one for its job, or let itself in.
        match lost.kind.as_str() {
            "queue.admitted" => {
                if let Some(resource) = detail["to"]["resource"].as_str() {
                    let_in.insert((lost.cause.clone(), resource.to_owned(), detail["who"].to_string()));
                }
            }
            "resource.taken" if let_in.contains(&(lost.cause.clone(), row_id.clone(), detail["by"].to_string())) => continue,
            _ => {}
        }
        if lost.kind == "board.posted" {
            undone.posted.extend(lost.post.clone());
        }
        // One this build cannot read (a newer one's) is no thread's.
        let Ok(Actor::Thread { thread }) = serde_json::from_str(&row.get::<_, String>(5)?) else { continue };
        lost.quiet |= lost.kind == "job.asked" && !detail["sandbox"].is_null() && swept.contains(&(row_id, thread.to_string()));
        if lost.quiet || told(&lost.kind, &detail) {
            newest_first.entry(thread).or_default().push(lost);
        }
    }
    for (thread, lost) in newest_first {
        undone.writes.entry(thread).or_default().extend(lost.into_iter().rev());
    }
    Ok(())
}

/// Whether an event is a write its thread would do again: not one the hub
/// appended on its behalf beside it, nor a mark that it read or is still at
/// something ([`quiet`]).
fn told(kind: &str, detail: &Value) -> bool {
    if let Some(job) = kind.strip_prefix("job.") {
        return job == "asked";
    }
    match kind {
        "thread.message_queued" | "thread.steered" => return !hub_made(detail),
        // The queue's own, but for what somebody asked of it: only a
        // resource with no room is waited for by asking for it (any other
        // wait is a turn's), a move says where `to`, and only a cancel
        // nobody asked for says `why`.
        "queue.entered" => return detail["waits_for"]["kind"] == "resource",
        "queue.run_next" => return true,
        "queue.moved" => return !detail["to"].is_null(),
        "queue.cancelled" => return detail["why"].is_null(),
        _ => {}
    }
    let beside = matches!(
        kind,
        "board.woke"
            | "item.wait_resolved"
            | "item.source_told"
            | "wait.opened"
            | "wake.fired"
            | "hive.told"
            | "outcome.plan_changed"
            | "ask.answer_used"
            | "rule.used"
            | "recall.answered"
            | "sidebar_page.called"
            | "thread.queued"
            | "thread.progress"
            | "thread.helper_ended"
            | "thread.resume_queued"
            | "thread.registry_nudged"
    );
    !beside && !quiet(kind) && !["queue.", "run.", "thread.turn_"].iter().any(|family| kind.starts_with(family))
}

/// Whether an event is the point of its command, and yet none a thread is
/// told of: it read something, is still at it, or ended a job. What the
/// command appended beside it (a board watch of another thread's it woke, an
/// item parked on that job) is told no more than it is.
fn quiet(kind: &str) -> bool {
    matches!(kind, "board.acked" | "task.renewed" | "item.renewed" | "thread.seen" | "job.ended")
}

/// Whether the message an event queued or steered is the hub's own, told a
/// thread on another's doing (a board watch of what it wrote, say): its id
/// says what it is for (`board:<watch>:...`, `told:...`), where a message
/// somebody sent has a bare one. Which thread it went to is not the
/// writer's to hear.
fn hub_made(detail: &Value) -> bool {
    detail["message"].as_str().is_some_and(|id| !id.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// How far a kind of event is from the point of its command (0: it is the
/// point): told only where the command appended none nearer. A message
/// telling Hive of an item handed to it goes with the item, a board watch
/// that ended as it fired with the message it fired on, a thread named from
/// its first message with that message; done alone, each is told. So with a
/// registration: it goes with the message or the new name (`renamed`) it was
/// written from, and a name given by registering goes with that. (Where
/// registrations are all a thread lost, [`notice`] says nothing.)
fn aside(kind: &str, detail: &Value) -> u8 {
    match kind {
        "thread.registered" if detail["renamed"] == true => 4,
        "thread.renamed" => 3,
        "thread.registered" | "thread.unarchived" | "thread.helper_wait_set" | "item.woken" | "wake.set" | "wake.cancelled" => 2,
        "thread.message_queued" | "thread.steered" | "board.channel_created" | "board.watch_removed" | "board.schedule_ended" => 1,
        "item.overlap" | "wait.removed" => 1,
        _ if kind.starts_with("thing.") => 1,
        _ => 0,
    }
}

/// The board message an event is of, by its seq.
fn seq_of(kind: &str, detail: &Value) -> Option<u64> {
    detail["seq"].as_u64().filter(|_| kind.starts_with("board.") || kind.starts_with("task."))
}

/// What an event wrote, as its thread knows it: a board message by its seq
/// and channel, a wiki page by its name, a wait in the queue by the thread
/// or job that waits (and a place in line by what for, too), anything else
/// by its id.
fn named(kind: &str, row_id: &str, detail: &Value) -> String {
    let clean = |text: &str| text.chars().filter(|c| !c.is_control() && *c != '`').take(NAME_CHARS).collect::<String>();
    if let Some(seq) = seq_of(kind, detail) {
        return match detail["path"].as_str() {
            Some(path) => format!("#{seq} in `{}`", clean(path)),
            None => format!("#{seq}"),
        };
    }
    let slug = detail["slug"].as_str().filter(|_| kind.starts_with("wiki."));
    // An entry's id is its `Runner::key`: `thread:thr_...` or `job:job_...`.
    let waiter = row_id.split_once(':').map(|(_, id)| id).filter(|_| kind.starts_with("queue."));
    if let (Some(waiter), "queue.entered", Some(resource)) = (waiter, kind, detail["waits_for"]["resource"].as_str()) {
        return format!("`{}` for `{}`", clean(waiter), clean(resource));
    }
    format!("`{}`", clean(slug.or(waiter).unwrap_or(row_id)))
}

/// Where a kind of write goes in a notice (the lowest first), and what it is
/// called there.
fn group(kind: &str) -> (u8, String) {
    let words = match kind {
        "board.posted" => "board messages posted",
        "item.held" => "items handed on or held",
        "item.closed" => "items closed",
        "item.claimed" => "items claimed",
        "item.released" => "items released",
        "item.filed" => "items filed",
        "item.joined" => "items filed into one already open",
        "item.overlap" => "item overlaps decided",
        "item.dispatched" => "workers started on items",
        "wake.set" => "wakes set",
        "wait.added" => "waits added to",
        "wait.removed" => "waits taken off",
        "ask.raised" => "asks raised",
        "wiki.written" => "wiki pages written",
        "decision.recorded" => "decisions recorded",
        "outward.action_recorded" => "outward actions logged",
        "thread.created" => "threads started",
        "thread.message_queued" | "thread.steered" => "messages sent to threads",
        "thread.renamed" => "threads renamed",
        "thread.helper_wait_set" => "waits on helpers set",
        "thread.registered" => "thread registrations",
        "job.asked" => "jobs started",
        "queue.entered" => "threads or jobs put in line for a resource",
        "queue.run_next" => "queued threads or jobs set to run next",
        "queue.moved" => "queued threads or jobs moved to wait for something else",
        "queue.cancelled" => "threads or jobs taken out of the queue",
        other => other,
    };
    let rank = match kind.split('.').next().unwrap_or_default() {
        _ if kind == "thread.registered" => 9,
        "board" | "task" => 0,
        "item" | "wait" => 1,
        "ask" => 2,
        "wiki" | "decision" => 3,
        "outward" => 4,
        _ => 5,
    };
    (rank, words.to_owned())
}

/// The notice a thread is sent of what it lost; none where that is nothing
/// it need be told, or registrations alone: no turn is worth starting for
/// those, as the hub asks a thread at work for a fresh one by itself.
/// `reissued`: the lost board messages whose seq another message has now.
fn notice(restore: &HubRestored, lost: &[Lost], reissued: &HashSet<(ProjectId, u64)>) -> Option<String> {
    let mut nearest: HashMap<&str, u8> = HashMap::new();
    for l in lost {
        if let Some(cause) = l.cause.as_deref() {
            nearest.entry(cause).and_modify(|n| *n = l.aside.min(*n)).or_insert(l.aside);
        }
    }
    let mut groups: Vec<(u8, String, Vec<&str>)> = Vec::new();
    let mut worth_a_turn = false;
    for l in lost.iter().filter(|l| l.cause.as_deref().is_none_or(|cause| nearest[cause] == l.aside) && !l.quiet) {
        worth_a_turn |= l.kind != "thread.registered";
        let (rank, words) = group(&l.kind);
        match groups.iter_mut().find(|(_, of, _)| *of == words) {
            Some((_, _, whats)) if whats.contains(&l.what.as_str()) => {}
            Some((_, _, whats)) => whats.push(&l.what),
            None => groups.push((rank, words, vec![l.what.as_str()])),
        }
    }
    groups.sort_by_key(|(rank, ..)| *rank);
    let (mut list, mut said, mut left) = (String::new(), 0, 0);
    for (_, words, whats) in &groups {
        let mut open = false;
        for what in whats {
            if said == NAMED_MOST || list.len() + words.len() + what.len() > LIST_BYTES {
                left += 1;
                continue;
            }
            list.push_str(&if open { format!(", {what}") } else { format!("\n- {words}: {what}") });
            (open, said) = (true, said + 1);
        }
    }
    if !worth_a_turn {
        return None;
    }
    if left > 0 {
        list.push_str(&format!("\n- and {left} more"));
    }
    let at = |ms: Millis| chrono::DateTime::from_timestamp_millis(ms).map_or_else(|| ms.to_string(), |at| at.format("%Y-%m-%d %H:%M:%SZ").to_string());
    let window = match restore.copy_at {
        0 => format!("before {}", at(restore.at)),
        copy_at => format!("between {} and {}", at(copy_at), at(restore.at)),
    };
    let again: BTreeSet<u64> = lost.iter().filter_map(|l| l.post.as_ref()).filter(|post| reissued.contains(post)).map(|(_, seq)| *seq).collect();
    let numbers = if again.is_empty() {
        "A lost board number is not given to another message: a reply to it is refused.".to_owned()
    } else {
        let mut said = again.iter().take(REISSUED_MOST).map(|seq| format!("#{seq}")).collect::<Vec<_>>().join(", ");
        if again.len() > REISSUED_MOST {
            said.push_str(&format!(" and {} more", again.len() - REISSUED_MOST));
        }
        format!("Lost board numbers now given to other messages: {said}. Do NOT reply to these: it would land in another thread. Read a lost number before you use it.")
    };
    Some(format!(
        "The hub's database was rolled back to an earlier copy (rollback `{}`) after an update failed. What this thread wrote to it {window} was answered as done, and is gone:{list}\n\
         Check how each stands now, and do again what is still needed. {numbers} Nothing outside the hub's database was undone (a message sent to someone, a branch pushed, a file written), so check before doing any of that again.",
        restore.id
    ))
}

/// Whether `row` is told what a rollback undid of its writes. Not one
/// archived, nor the hub's own hidden one-shot worker, nor a contact's
/// conversation: what that is told, it may say to them.
fn hears(row: &Thread) -> bool {
    row.state != ThreadState::Archived && !row.origin.is_hidden_hub() && !crate::stale_work::contact_owned(row)
}

/// Whether a command refused so may be taken at the next start.
fn may_pass(refused: &pill_proto::Rejected) -> bool {
    matches!(refused, pill_proto::Rejected::Failed { .. } | pill_proto::Rejected::Full { .. }) || crate::record::is_frozen_out(refused)
}

/// Puts right what the watchdog's last restore of the databases (`restore`)
/// undid of the record at `live`, before anything is served from it. Done
/// once for a rollback, as noted in the record; begun again at the next
/// start where something passing was in the way, each thread told once all
/// the same (its notice's command id is the rollback's and its own). Never
/// keeps the hub from starting: what cannot be read is said and passed over.
/// Nothing on a `shadow` hub, nor on the copy a hub that moved left behind.
pub(crate) async fn reconcile(record: &Record, restore: Option<HubRestored>, data: &Path, live: &Path, shadow: bool) {
    let Some(restore) = restore.filter(|_| !shadow && !record.is_demoted()) else { return };
    let id = restore.id.clone();
    match record.rollback_reconciled(id.clone()).await {
        Ok(false) => {}
        Ok(true) => return,
        Err(err) => {
            eprintln!("pill-hub: whether rollback {id} was put right could not be read, so it is looked at again at the next start: {err}");
            return;
        }
    }
    // An old one's writes are told to nobody, so they are not looked for.
    let tells = restore.recent_at(record.now()).is_some();
    let (data, live, of) = (data.to_path_buf(), live.to_path_buf(), restore.clone());
    let undone = match tokio::task::spawn_blocking(move || inspect_failed_records(&data, &live, &of, tells)).await {
        Ok(undone) => undone,
        Err(err) => {
            eprintln!("pill-hub: what rollback {id} undid was not read, so it is looked at again at the next start: {err}");
            return;
        }
    };
    let mut again = false;
    for unread in &undone.unread {
        again |= unread.passing;
        let next = if unread.passing { "it is read again at the next start" } else { "that is passed over" };
        eprintln!("pill-hub: what rollback {id} undid could not all be read; {next}: {}", unread.why);
    }
    if undone.cut {
        eprintln!("pill-hub: rollback {id} undid more than {EVENTS_MOST} events: only the newest were looked at");
    }
    // First, and however long ago the rollback was: a seq is never given
    // twice.
    if !undone.floors.is_empty() {
        if let Err(err) = record.advance_board_seq_floors(undone.floors.into_iter().collect()).await {
            again = true;
            eprintln!("pill-hub: the boards could not be moved past what rollback {id} undid: {err}");
        }
    }
    // Told once, so told whole: not before all of it is read, nor while a
    // lost seq may still be given again.
    if again || (tells && !tell(record, &restore, undone.writes, undone.posted).await) {
        return;
    }
    if let Err(err) = record.mark_rollback_reconciled(id.clone(), record.now()).await {
        eprintln!("pill-hub: rollback {id} was put right, but that could not be noted: {err}");
    }
}

/// Tells each thread what it lost. False where one could not be told now
/// and may be at the next start.
async fn tell(record: &Record, restore: &HubRestored, writes: BTreeMap<ThreadId, Vec<Lost>>, posted: HashSet<(ProjectId, u64)>) -> bool {
    if writes.is_empty() {
        return true;
    }
    let of = restore.clone();
    let read = record
        .read(move |store| {
            let mut reissued = HashSet::new();
            for (project, seq) in posted {
                if store.board_post(&project, seq)?.is_some() {
                    reissued.insert((project, seq));
                }
            }
            let mut told = Vec::new();
            let mut passed = 0;
            for (thread, lost) in writes {
                let Some(text) = notice(&of, &lost, &reissued) else { continue };
                // One started since the copy is itself gone.
                let hears = match store.find::<Thread>(thread.as_str())?.filter(hears) {
                    Some(Thread { project: Some(project), .. }) => store.find::<Project>(project.as_str())?.is_none_or(|project| project.state != ProjectState::Archived),
                    Some(_) => true,
                    None => false,
                };
                if hears {
                    told.push((thread, text));
                } else {
                    passed += 1;
                }
            }
            Ok((told, passed))
        })
        .await;
    let (notices, passed) = match read {
        Ok(read) => read,
        Err(err) => {
            eprintln!("pill-hub: the threads rollback {} undid writes of could not be read, so they are told at the next start: {err}", restore.id);
            return false;
        }
    };
    if notices.is_empty() && passed == 0 {
        return true;
    }
    let (mut told, mut whole) = (0, true);
    for (thread, text) in notices {
        let say = Command::ThreadSend(ThreadText { thread: thread.clone(), text, mentions: Vec::new(), execution_target: None, draft: None });
        match record.hub(format!("rollback:{}:wake:{thread}", restore.id), say).await {
            Ok(_) => told += 1,
            Err(err) => {
                eprintln!("pill-hub: thread {thread} was not told what rollback {} undid: {err:?}", restore.id);
                whole &= !may_pass(&err);
            }
        }
    }
    eprintln!("pill-hub: rollback {}: {told} threads told what it undid, {passed} passed over (gone, archived, hidden or a contact's)", restore.id);
    whole
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::Arc;

    use pill_proto::{Applied, BoardReason, Envelope, Output, ProjectRole, Rejected, Role, Scope};
    use serde_json::json;

    use super::*;
    use crate::clock::ManualClock;

    /// A hub's folder with its record open, and the watchdog's own copy and
    /// restore of it.
    struct World {
        dir: PathBuf,
        clock: Arc<ManualClock>,
        record: Record,
        me: Actor,
        project: String,
        sent: AtomicU32,
    }

    impl Drop for World {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn open(dir: &Path, clock: Arc<ManualClock>) -> Record {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let grouping = crate::transcripts::Grouping { every: std::time::Duration::from_millis(5), most: 1_000, backlog: 10_000 };
        let transcripts = crate::transcripts::Transcripts::open(&dir.join("transcripts.db"), grouping, crate::outbox::Outbox::with_bound(64), tx.clone()).unwrap();
        Record::open(&dir.join("record.db"), transcripts.said().unwrap(), clock, tx, false, pill_proto::DEFAULT_REGISTRY_NUDGE_MS, pill_record::DEFAULT_BOARD_SWEEP_MS).unwrap()
    }

    fn made(applied: Applied) -> String {
        match applied.output {
            Output::Created { row } => row.id,
            other => panic!("{other:?}"),
        }
    }

    fn agent(thread: &str) -> Actor {
        Actor::Thread { thread: thread.parse().unwrap() }
    }

    impl World {
        async fn new(name: &str) -> World {
            let dir = std::env::temp_dir().join(format!("pill-hub-rollback-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(dir.join("upgrade")).unwrap();
            let clock = Arc::new(ManualClock::at(1_800_000_000_000));
            let owner = crate::record::init(&dir.join("record.db"), "A workspace", "Its owner", clock.as_ref()).unwrap();
            let record = open(&dir, clock.clone());
            let mut w = World { dir, clock, record, me: Actor::Member { member: owner }, project: String::new(), sent: AtomicU32::new(0) };
            w.project = made(w.ok(w.me.clone(), "project.create", json!({ "name": "Ops" })).await);
            w
        }

        async fn send(&self, actor: Actor, name: &str, args: Value) -> Result<Applied, Rejected> {
            self.clock.advance(1_000);
            let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap();
            self.record.apply(Envelope::new(format!("t{}", self.sent.fetch_add(1, Ordering::Relaxed)), actor, command)).await
        }

        async fn ok(&self, actor: Actor, name: &str, args: Value) -> Applied {
            self.send(actor, name, args).await.unwrap_or_else(|err| panic!("{name}: {err:?}"))
        }

        async fn thread(&self, title: &str) -> String {
            made(self.ok(self.me.clone(), "thread.create", json!({ "project": self.project, "title": title })).await)
        }

        async fn post(&self, thread: &str, body: &str) -> u64 {
            match self.ok(agent(thread), "board.post", json!({ "channel": "waves/active", "body": body })).await.output {
                Output::Board { board } => board.seq.unwrap(),
                other => panic!("{other:?}"),
            }
        }

        async fn head(&self) -> u64 {
            let project = self.project.parse().unwrap();
            self.record.read(move |store| store.board_head(&project)).await.unwrap()
        }

        /// What waits in `thread`'s queue; none for one that is not there.
        async fn told(&self, thread: &str) -> Vec<String> {
            let of = thread.to_owned();
            self.record.read(move |store| store.find::<Thread>(&of)).await.unwrap().map(|row| row.queued.into_iter().map(|m| m.text).collect()).unwrap_or_default()
        }

        /// The watchdog's copy of the databases before an update, and when.
        fn copied(&self) -> (PathBuf, Millis) {
            let at = self.clock.advance(1_000);
            (pill_watchdog::snapshot(&self.dir, &format!("0.2.{at}")).unwrap(), at)
        }

        /// The update failed: the databases put back as rollback `id`, said
        /// as the watchdog says it, and the record opened again on them. It
        /// is not put right yet. Answers the folder the failed run's are in.
        fn rolled_back(&mut self, id: &str, (copy, copy_at): &(PathBuf, Millis)) -> PathBuf {
            let at = self.clock.advance(60_000);
            let aside = pill_watchdog::failed_folder(&self.dir, "0.2.0", at);
            let pending: pill_watchdog::Pending = serde_json::from_value(json!({ "from": "0.1.0", "to": "0.2.0", "swapped": [], "snapshot": copy, "at": copy_at })).unwrap();
            let marked = pill_watchdog::rollback_marker(&pending, "it did not come up", &aside, || id.to_owned());
            pill_watchdog::restore_into(&self.dir, copy, &aside).unwrap();
            std::fs::write(pill_watchdog::restored_path(&self.dir), pill_watchdog::restored_marker(&marked, at).to_string()).unwrap();
            std::fs::write(self.last(), pill_watchdog::rollback_last(&marked, "it did not come up", &[], at).to_string()).unwrap();
            self.restart();
            aside
        }

        fn last(&self) -> PathBuf {
            self.dir.join("upgrade/last.json")
        }

        fn restart(&mut self) {
            self.clock.advance(1_000);
            self.record = open(&self.dir, self.clock.clone());
        }

        async fn reconcile_as(&self, shadow: bool) {
            reconcile(&self.record, crate::transcripts::read_restored(&self.dir), &self.dir, &self.dir.join("record.db"), shadow).await;
        }

        async fn reconcile(&self) {
            self.reconcile_as(false).await;
        }

        /// Writes to a database of the hub's beside its record's own writer.
        fn raw(&self, db: &Path, sql: &str, params: impl rusqlite::Params) {
            assert_eq!(Connection::open(db).unwrap().execute(sql, params).unwrap(), 1, "{sql}");
        }

        /// The failed run wrote this as well: an event of `thread`'s.
        fn also(&self, aside: &Path, thread: &str, kind: &str, row_id: &str, detail: Value) {
            self.raw(
                &aside.join("record.db"),
                "INSERT INTO events SELECT seq + 1, rev, at, ?1, 'also-' || seq, ?2, row_kind, ?3, ?4 FROM events ORDER BY seq DESC LIMIT 1",
                rusqlite::params![json!({ "kind": "thread", "thread": thread }).to_string(), kind, row_id, detail.to_string()],
            );
        }

        async fn put_right(&self, id: &str) -> bool {
            self.record.rollback_reconciled(id.to_owned()).await.unwrap()
        }
    }

    /// itm_01MAW8W65RAMQF66MD3GM8PD99: the board seqs an update that failed
    /// gave out are never given again, over one rollback and the next, and
    /// a reply to a lost one is refused rather than land in another thread.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_board_seq_lost_to_a_rollback_is_never_given_again() {
        let mut w = World::new("seq").await;
        let a = w.thread("A").await;
        assert_eq!((w.post(&a, "one").await, w.post(&a, "two").await), (1, 2));
        let copy = w.copied();
        for n in 3..=5 {
            assert_eq!(w.post(&a, &format!("lost {n}")).await, n);
        }
        w.rolled_back("r1", &copy);
        assert_eq!(w.head().await, 2, "the premise: the record forgot them");
        w.reconcile().await;
        assert_eq!(w.head().await, 5);
        let refused = w.send(agent(&a), "board.reply", json!({ "thread": 4, "body": "On it" })).await.unwrap_err();
        assert!(matches!(refused, Rejected::Board { reason: BoardReason::NotFound, .. }), "{refused:?}");

        // Rolled back again before anything is posted: the failed run's own
        // floor is past every message it holds, and the copy put back has
        // none.
        w.rolled_back("r2", &copy);
        assert_eq!(w.head().await, 2);
        w.reconcile().await;
        assert_eq!(w.post(&a, "after both").await, 6);
        assert!(w.put_right("r2").await);
    }

    /// Each thread that wrote after the copy is told once what is gone, and
    /// no other: not one that wrote nothing, one archived, one started
    /// since the copy (gone itself), nor a thing on a shadow hub.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn each_thread_whose_writes_a_rollback_undid_is_told_once() {
        let mut w = World::new("told").await;
        let (a, b, c) = (w.thread("A").await, w.thread("B").await, w.thread("C").await);
        w.post(&b, "before the copy").await;
        let outcome = made(w.ok(w.me.clone(), "outcome.create", json!({ "project": w.project, "title": "Keys" })).await);
        let filed = w.ok(w.me.clone(), "item.file", json!({ "outcome": outcome, "title": "Rotate the keys", "holder": { "kind": "agent" } })).await;
        let Output::Filed { item, .. } = &filed.output else { panic!("{filed:?}") };
        w.ok(agent(&a), "item.claim", json!({ "item": item, "thread": a, "lease": 3_600_000 })).await;
        w.ok(w.me.clone(), "thread.archive", json!({ "thread": c })).await;
        let hive = {
            let scope = Scope::Project { project: w.project.parse().unwrap() };
            w.record.read(|store| store.all::<Role>()).await.unwrap().into_iter().find(|role| role.project_role == Some(ProjectRole::Hive) && role.scope == scope).unwrap().id
        };
        let copy = w.copied();

        w.ok(w.me.clone(), "thread.unarchive", json!({ "thread": c })).await;
        let lost = w.post(&a, "Handing this back").await;
        w.ok(agent(&a), "item.hold", json!({ "item": item, "holder": { "kind": "agent", "role": hive } })).await;
        w.post(&c, "archived in the copy").await;
        let d = w.thread("D").await;
        w.post(&d, "started since").await;
        w.rolled_back("r1", &copy);
        let before = [w.told(&a).await, w.told(&b).await, w.told(&c).await];

        w.reconcile_as(true).await;
        assert!(!w.put_right("r1").await && w.head().await < lost, "a shadow hub changes nothing");
        assert_eq!([w.told(&a).await, w.told(&b).await, w.told(&c).await], before);

        w.reconcile().await;
        assert!(w.put_right("r1").await);
        let told = w.told(&a).await;
        assert_eq!(told.len(), before[0].len() + 1, "{told:?}");
        let text = told.last().unwrap();
        for said in ["rollback `r1`", "between 2027-01-15", &format!("\n- board messages posted: #{lost} in `waves/active`"), &format!("\n- items handed on or held: `{item}`")] {
            assert!(text.contains(said), "{said}: {text}");
        }
        assert!(text.contains("a reply to it is refused") && !text.contains("now given to other messages"), "none was given again: {text}");
        assert!(text.len() < 2_048, "{}", text.len());
        assert_eq!((w.told(&b).await, w.told(&c).await, w.told(&d).await), (before[1].clone(), before[2].clone(), Vec::new()));

        // The next start does nothing again; nor would one cut short before
        // it was noted, whose record has gone on past the revisions lost.
        w.restart();
        w.reconcile().await;
        assert_eq!(w.told(&a).await, told);
        for n in 0..40 {
            w.post(&b, &format!("since the rollback {n}")).await;
        }
        rusqlite::Connection::open(w.dir.join("record.db")).unwrap().execute("DELETE FROM rollback_reconciled", []).unwrap();
        w.reconcile().await;
        assert!(w.put_right("r1").await);
        assert_eq!((w.told(&a).await, w.told(&b).await), (told, before[1].clone()));
    }

    /// Rolled back to a build that puts nothing right, the record is written
    /// past the revisions lost before this build opens it: what was lost is
    /// still told whole, and what was written since is not taken for it. The
    /// lost seqs that build gave again are said to be other messages' now.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn what_a_rollback_undid_is_told_though_the_record_has_been_written_since() {
        let mut w = World::new("later").await;
        let (a, b) = (w.thread("A").await, w.thread("B").await);
        let copy = w.copied();
        let lost = w.post(&a, "lost").await;
        w.rolled_back("r1", &copy);
        for n in 0..10 {
            w.post(&b, &format!("since the rollback {n}")).await;
        }
        w.restart();
        w.reconcile().await;
        let told = w.told(&a).await;
        let [text] = told.as_slice() else { panic!("{told:?}") };
        assert!(text.contains(&format!("#{lost} in")), "{text}");
        assert!(text.contains(&format!("now given to other messages: #{lost}. Do NOT reply")) && !text.contains("is refused"), "{text}");
        assert!(w.told(&b).await.is_empty());
    }

    /// A rollback of days ago still moves the boards on, and wakes nobody.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_old_rollback_moves_the_boards_and_tells_nobody() {
        let mut w = World::new("old").await;
        let a = w.thread("A").await;
        let copy = w.copied();
        let lost = w.post(&a, "lost").await;
        w.rolled_back("r1", &copy);
        let restore = crate::transcripts::read_restored(&w.dir).unwrap();
        for wanted in [true, false] {
            let undone = inspect_failed_records(&w.dir, &w.dir.join("record.db"), &restore, wanted);
            assert_eq!((undone.floors.values().copied().collect::<Vec<_>>(), undone.writes.len(), undone.posted.len()), (vec![lost], wanted as usize, wanted as usize), "its writes are looked for only where they are told");
        }
        w.clock.advance(pill_proto::wire::HUB_RESTORE_RECENT_MS);
        w.reconcile().await;
        assert_eq!(w.head().await, lost);
        assert!(w.told(&a).await.is_empty() && w.put_right("r1").await);
    }

    /// What cannot be read is passed over, once, and the hub goes on; what a
    /// newer build wrote is read.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_failed_run_that_cannot_be_read_never_stops_the_hub() {
        // Each after a rollback with one message lost. Whether it is found.
        type Harm = fn(&World, &Path);
        let cases: [(&str, bool, Harm); 8] = [
            ("a message of no board", true, |w, aside| w.raw(&aside.join("record.db"), "INSERT INTO r_board_post (id, rev, created_rev, gone, body) VALUES ('bpo_none', 1, 1, 0, '{}')", [])),
            ("no last.json", false, |w, _| std::fs::remove_file(w.last()).unwrap()),
            ("another update's last.json", false, |w, _| std::fs::write(w.last(), json!({ "result": "done", "to": "0.3.0" }).to_string()).unwrap()),
            ("another rollback's last.json", false, |w, aside| std::fs::write(w.last(), json!({ "result": "rolled_back", "rollback_id": "r0", "kept_folders": [aside] }).to_string()).unwrap()),
            ("no folder", false, |_, aside| std::fs::remove_dir_all(aside).unwrap()),
            ("no database of a record", false, |_, aside| {
                for file in ["record.db", "record.db-wal", "record.db-shm"] {
                    let _ = std::fs::remove_file(aside.join(file));
                }
            }),
            ("a damaged record", false, |_, aside| {
                let _ = std::fs::remove_file(aside.join("record.db-wal"));
                std::fs::write(aside.join("record.db"), [7u8; 8_192]).unwrap();
            }),
            ("a newer build's record, in the first folder alone", true, |w, aside| {
                let newer = rusqlite::Connection::open(aside.join("record.db")).unwrap();
                newer.pragma_update(None, "user_version", 9_999).unwrap();
                newer.execute("INSERT INTO events SELECT seq + 1, rev, at, '{\"kind\":\"newer\"}', cause, 'thing.of_a_newer_build', row_kind, row_id, detail FROM events ORDER BY seq DESC LIMIT 1", []).unwrap();
                std::fs::write(w.last(), json!({ "result": "rolled_back", "rollback_id": "r1", "kept": aside }).to_string()).unwrap();
            }),
        ];
        for (n, (what, found, harm)) in cases.into_iter().enumerate() {
            let mut w = World::new(&format!("harm-{n}")).await;
            let a = w.thread("A").await;
            let copy = w.copied();
            let lost = w.post(&a, "lost").await;
            let aside = w.rolled_back("r1", &copy);
            harm(&w, &aside);
            w.reconcile().await;
            assert_eq!(w.head().await, if found { lost } else { 0 }, "{what}");
            assert_eq!(w.told(&a).await.len(), found as usize, "{what}");
            assert!(w.put_right("r1").await, "{what}: never looked at again");
            assert_eq!(w.post(&a, "goes on").await, if found { lost + 1 } else { 1 }, "{what}");
        }
    }

    /// What a thread did is told by the kind it did, though nothing else came
    /// of it; what the hub did beside it on other threads never is, nor is a
    /// mark that woke one.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn only_what_a_thread_did_itself_is_told_and_all_of_it() {
        let mut w = World::new("kinds").await;
        let (acks, watches, sends, waits, frees, joins) = (w.thread("Acks").await, w.thread("Watches").await, w.thread("Sends").await, w.thread("Waits").await, w.thread("Frees").await, w.thread("Joins").await);
        let unnamed = w.thread("").await;
        let outcome = made(w.ok(w.me.clone(), "outcome.create", json!({ "project": w.project, "title": "Keys" })).await);
        let mut items = Vec::new();
        for n in 0..4 {
            let filed = w.ok(w.me.clone(), "item.file", json!({ "outcome": outcome, "title": format!("Task {n}"), "holder": { "kind": "agent" }, "things": [{ "key": format!("tracker.example/issue/{n}") }] })).await;
            let Output::Filed { item, .. } = &filed.output else { panic!("{filed:?}") };
            items.push(item.to_string());
        }
        let on = |waiter: &str, item: &str| json!({ "waiter": { "kind": "item", "item": waiter }, "on": { "kind": "item", "item": item } });
        w.ok(w.me.clone(), "wait.add", on(&items[2], &items[3])).await;
        let seq = w.post(&watches, "read me").await;
        for once in [true, false] {
            w.ok(agent(&watches), "board.watch", json!({ "scope": "*", "on": ["ack"], "once": once })).await;
        }
        let copy = w.copied();

        w.ok(agent(&acks), "board.react", json!({ "seq": seq, "name": "seen" })).await;
        assert!(!w.told(&watches).await.is_empty(), "the premise: the ack woke another thread");
        w.ok(agent(&sends), "thread.send", json!({ "thread": unnamed, "text": "Look at the build" })).await;
        let named = unnamed.clone();
        assert_eq!(w.record.read(move |store| store.find::<Thread>(&named)).await.unwrap().unwrap().title, "Look at the build", "the premise: the message named it");
        w.ok(agent(&waits), "wait.add", on(&items[0], &items[1])).await;
        w.ok(agent(&frees), "wait.remove", on(&items[2], &items[3])).await;
        let joined = w.ok(agent(&joins), "item.file", json!({ "outcome": outcome, "title": "Task 1", "things": [{ "key": "tracker.example/issue/1" }] })).await;
        assert!(matches!(&joined.output, Output::Filed { how: pill_proto::FiledAs::Merged, .. }), "the premise: {joined:?}");
        w.rolled_back("r1", &copy);
        w.reconcile().await;

        assert!(w.put_right("r1").await);
        for thread in [&acks, &watches, &unnamed] {
            assert_eq!(w.told(thread).await, Vec::<String>::new());
        }
        for (thread, line) in [
            (&sends, format!("- messages sent to threads: `{unnamed}`")),
            (&waits, format!("- waits added to: `{}`", items[0])),
            (&frees, format!("- waits taken off: `{}`", items[2])),
            (&joins, format!("- items filed into one already open: `{}`", items[1])),
        ] {
            let told = w.told(thread).await;
            let [text] = told.as_slice() else { panic!("{line}: {told:?}") };
            assert_eq!(text.lines().filter(|line| line.starts_with("- ")).collect::<Vec<_>>(), [line.as_str()]);
        }
    }

    /// What a Hive's batch and a word on the queue wrote is told by the one
    /// event of it under the thread's own name; a job stopped before it
    /// started is not, nor the item it woke.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_batch_dispatch_and_the_queues_changes_are_told_and_a_stopped_job_is_not() {
        let mut w = World::new("queue").await;
        let workhorse = {
            let scope = Scope::Project { project: w.project.parse().unwrap() };
            w.record.read(|store| store.all::<Role>()).await.unwrap().into_iter().find(|role| role.project_role == Some(ProjectRole::Workhorse) && role.scope == scope).unwrap().id
        };
        // A thread the member starts is a discussion with the project's Hive.
        let (hive, holds, waits, stops) = (w.thread("Hive").await, w.thread("Holds").await, w.thread("Waits").await, w.thread("Stops").await);
        let (hurries, moves, cancels) = (w.thread("Hurries").await, w.thread("Moves").await, w.thread("Cancels").await);
        let outcome = made(w.ok(w.me.clone(), "outcome.create", json!({ "project": w.project, "title": "Keys" })).await);
        let mut items = Vec::new();
        for title in ["Rotate the keys", "After the job"] {
            let filed = w.ok(w.me.clone(), "item.file", json!({ "outcome": outcome, "title": title })).await;
            let Output::Filed { item, .. } = &filed.output else { panic!("{filed:?}") };
            items.push(item.to_string());
        }
        // Held for the role already, so the batch hands it on to nobody.
        w.ok(w.me.clone(), "item.hold", json!({ "item": items[0], "holder": { "kind": "agent", "role": workhorse }, "auto_dispatch": false })).await;
        let job = made(w.ok(w.me.clone(), "job.start", json!({ "thread": stops, "command": "ls" })).await);
        w.ok(w.me.clone(), "item.park", json!({ "item": items[1], "event": format!("job.ended:{job}") })).await;
        let mut resources = Vec::new();
        for name in ["Printer", "Plotter"] {
            let resource = made(w.ok(w.me.clone(), "resource.add", json!({ "name": name, "at_once": 1 })).await);
            w.ok(agent(&holds), "resource.take", json!({ "resource": resource })).await;
            resources.push(resource);
        }
        let queued = w.ok(agent(&waits), "resource.take", json!({ "resource": resources[0] })).await;
        assert!(matches!(queued.output, Output::Queued { .. }), "the premise: {queued:?}");
        let copy = w.copied();
        let before = [w.told(&holds).await, w.told(&waits).await, w.told(&stops).await];

        let who = json!({ "kind": "thread", "thread": waits });
        let batch = w.ok(agent(&hive), "item.batch", json!({ "action": "dispatch", "items": [items[0]], "role": workhorse })).await;
        assert!(matches!(&batch.output, Output::Batched { succeeded: 1, .. }), "the premise: {batch:?}");
        w.ok(agent(&hurries), "queue.run_next", json!({ "who": who })).await;
        w.ok(agent(&moves), "queue.move", json!({ "who": who, "to": { "kind": "resource", "resource": resources[1] } })).await;
        w.ok(agent(&cancels), "queue.cancel", json!({ "who": who })).await;
        let stopped = w.ok(agent(&stops), "job.stop", json!({ "job": job })).await;
        assert!(stopped.events.iter().any(|event| event.kind == pill_proto::EventKind::ItemWoken && event.actor == agent(&stops)), "the premise: {stopped:?}");
        w.rolled_back("r1", &copy);
        w.reconcile().await;

        assert!(w.put_right("r1").await);
        assert_eq!([w.told(&holds).await, w.told(&waits).await, w.told(&stops).await], before);
        for (thread, line) in [
            (&hive, format!("- workers started on items: `{}`", items[0])),
            (&hurries, format!("- queued threads or jobs set to run next: `{waits}`")),
            (&moves, format!("- queued threads or jobs moved to wait for something else: `{waits}`")),
            (&cancels, format!("- threads or jobs taken out of the queue: `{waits}`")),
        ] {
            let told = w.told(thread).await;
            let text = told.last().unwrap_or_else(|| panic!("{line}: told nothing"));
            assert_eq!(text.lines().filter(|line| line.starts_with("- ")).collect::<Vec<_>>(), [line.as_str()]);
        }
    }

    /// A place in line for a resource is told, and so is one taken outright,
    /// whoever for. One the queue gave as another write made room is not:
    /// that write alone is, though its thread let itself in.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_place_in_line_and_a_resource_taken_are_told_and_who_was_let_in_is_not() {
        let mut w = World::new("room").await;
        let (holds, queues, takes, for_job) = (w.thread("Holds").await, w.thread("Queues").await, w.thread("Takes").await, w.thread("For its job").await);
        let (moves, moved, gives, given, itself) = (w.thread("Moves").await, w.thread("Moved").await, w.thread("Gives").await, w.thread("Given").await, w.thread("Itself").await);
        let mut resources = Vec::new();
        for name in ["Full", "Given back", "Room for one moved", "Room for itself", "Free", "Free for a job"] {
            resources.push(made(w.ok(w.me.clone(), "resource.add", json!({ "name": name, "at_once": 1 })).await));
        }
        let [full, back, room, own, free, jobs] = resources.as_slice() else { panic!("{resources:?}") };
        for (thread, resource) in [(&holds, full), (&gives, back)] {
            assert!(matches!(w.ok(agent(thread), "resource.take", json!({ "resource": resource })).await.output, Output::Started), "the premise");
        }
        for (thread, resource) in [(&moved, full), (&itself, full), (&given, back)] {
            assert!(matches!(w.ok(agent(thread), "resource.take", json!({ "resource": resource })).await.output, Output::Queued { .. }), "the premise");
        }
        let job = made(w.ok(w.me.clone(), "job.start", json!({ "thread": for_job, "command": "ls" })).await);
        let copy = w.copied();
        let before = [w.told(&holds).await, w.told(&moved).await, w.told(&given).await];

        let queued = w.ok(agent(&queues), "resource.take", json!({ "resource": full })).await;
        assert!(matches!(queued.output, Output::Queued { .. }), "the premise: {queued:?}");
        w.ok(agent(&takes), "resource.take", json!({ "resource": free })).await;
        w.ok(agent(&for_job), "resource.take", json!({ "resource": jobs, "by": { "kind": "job", "job": job } })).await;
        let to = |thread: &str, resource: &str| json!({ "who": { "kind": "thread", "thread": thread }, "to": { "kind": "resource", "resource": resource } });
        for (by, name, args) in [
            (&moves, "queue.move", to(&moved, room)),
            (&itself, "queue.move", to(&itself, own)),
            (&gives, "resource.give_back", json!({ "resource": back })),
        ] {
            let applied = w.ok(agent(by), name, args).await;
            assert!(applied.events.iter().any(|event| event.kind == pill_proto::EventKind::ResourceTaken && event.actor == agent(by)), "the premise: {applied:?}");
        }
        w.rolled_back("r1", &copy);
        w.reconcile().await;

        assert!(w.put_right("r1").await);
        assert_eq!([w.told(&holds).await, w.told(&moved).await, w.told(&given).await], before);
        for (thread, line) in [
            (&queues, format!("- threads or jobs put in line for a resource: `{queues}` for `{full}`")),
            (&takes, format!("- resource.taken: `{free}`")),
            (&for_job, format!("- resource.taken: `{jobs}`")),
            (&moves, format!("- queued threads or jobs moved to wait for something else: `{moved}`")),
            (&itself, format!("- queued threads or jobs moved to wait for something else: `{itself}`")),
            (&gives, format!("- resource.given_back: `{back}`")),
        ] {
            let told = w.told(thread).await;
            let text = told.last().unwrap_or_else(|| panic!("{line}: told nothing"));
            assert_eq!(text.lines().filter(|line| line.starts_with("- ")).collect::<Vec<_>>(), [line.as_str()]);
        }
    }

    /// A helper that settles as the last work it had out goes is no write of
    /// the thread that let it go: a wake cancelled or a board watch removed
    /// is told as itself, and a job stopped not at all.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_helper_that_settles_is_not_told_beside_what_settled_it() {
        let mut w = World::new("settles").await;
        let boss = w.thread("Boss").await;
        let mut helpers = Vec::new();
        for title in ["Stops", "Cancels", "Unwatches"] {
            helpers.push(made(w.ok(agent(&boss), "thread.create", json!({ "title": title, "first_message": "Start." })).await));
        }
        let [stops, cancels, unwatches] = helpers.as_slice() else { panic!("{helpers:?}") };
        w.ok(w.me.clone(), "thread.wait_helpers", json!({ "thread": boss, "mode": "each", "helpers": helpers })).await;
        let job = made(w.ok(w.me.clone(), "job.start", json!({ "thread": stops, "command": "ls", "notify_on_end": false })).await);
        let wake = made(w.ok(agent(cancels), "wake.set", json!({ "target": { "kind": "thread", "thread": cancels }, "due_at": w.clock.advance(0) + 86_400_000 })).await);
        w.ok(agent(unwatches), "board.watch", json!({ "project": w.project })).await;
        let watch = w.record.read(|store| store.all::<pill_proto::BoardWatch>()).await.unwrap().into_iter().find(|watch| watch.thread.as_str() == unwatches).unwrap().id;
        // Each runs its first turn through, with that still out.
        for helper in &helpers {
            let row = |id: &String| {
                let id = id.clone();
                w.record.read(move |store| store.find::<Thread>(&id))
            };
            if row(helper).await.unwrap().unwrap().turn.is_none() {
                w.ok(Actor::Hub, "hub.turn_wanted", json!({ "thread": helper })).await;
            }
            let running = row(helper).await.unwrap().unwrap();
            assert_eq!(running.state, ThreadState::Running, "the premise: {running:?}");
            w.ok(Actor::Hub, "hub.queued_sent", json!({ "thread": helper, "message": running.queued[0].id })).await;
            w.ok(Actor::Hub, "hub.turn_ended", json!({ "thread": helper, "turn": running.turn, "how": "completed" })).await;
        }
        let copy = w.copied();
        let before = w.told(stops).await;

        for (by, name, args) in [(stops, "job.stop", json!({ "job": job })), (cancels, "wake.cancel", json!({ "wake": wake })), (unwatches, "board.unwatch", json!({ "watch": watch }))] {
            let applied = w.ok(agent(by), name, args).await;
            assert!(applied.events.iter().any(|event| event.kind == pill_proto::EventKind::ThreadHelperEnded && event.actor == agent(by)), "the premise: {applied:?}");
        }
        w.rolled_back("r1", &copy);
        w.reconcile().await;

        assert!(w.put_right("r1").await);
        assert_eq!(w.told(stops).await, before);
        for (thread, line) in [(cancels, format!("- wake.cancelled: `{wake}`")), (unwatches, format!("- board.watch_removed: `{watch}`"))] {
            let told = w.told(thread).await;
            let text = told.last().unwrap_or_else(|| panic!("{line}: told nothing"));
            assert_eq!(text.lines().filter(|line| line.starts_with("- ")).collect::<Vec<_>>(), [line.as_str()]);
        }
    }

    /// A sandbox job is told of here only where the sweep of jobs, by the
    /// notes it goes by, tells that thread of it no more.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_sandbox_job_the_sweep_tells_nobody_of_is_told_of_here() {
        let mut w = World::new("jobs").await;
        let (a, b) = (w.thread("A").await, w.thread("B").await);
        let copy = w.copied();
        let at = w.clock.advance(1_000);
        w.post(&a, "lost").await;
        let aside = w.rolled_back("r1", &copy);
        let job = |n: usize| format!("job_01JD000000000000000000000{n}");
        for n in 1..=5 {
            w.also(&aside, &a, "job.asked", &job(n), json!({ "sandbox": {} }));
        }
        // 1: its end wakes A. 2: noted nowhere. 3: it wakes nobody. 4: it
        // wakes B. 5: noted as it ran alone, and wakes A.
        let noted = |n: usize, wakes: Option<&str>| json!({ "job": job(n), "thread": a, "notify_thread": wakes, "created_at_ms": at });
        std::fs::write(w.dir.join("sandbox-job-journal.json"), json!({ "jobs": [noted(1, Some(&a)), noted(3, None), noted(4, Some(&b))] }).to_string()).unwrap();
        std::fs::write(
            w.dir.join("sandbox-active-jobs.json"),
            json!([{ "job": job(5), "provider_id": "p", "sandbox_id": "s", "made": true, "keep": false, "state_dir": "/s", "phase": "running", "deadline_epoch_ms": at, "thread": a, "notify_thread": a, "created_at_ms": at }]).to_string(),
        )
        .unwrap();
        w.reconcile().await;
        let told = w.told(&a).await;
        let [text] = told.as_slice() else { panic!("{told:?}") };
        assert_eq!([1, 2, 3, 4, 5].map(|n| text.contains(&job(n))), [false, true, true, true, false], "{text}");
        assert!(w.told(&b).await.is_empty());

        // The sweep goes by the journal only where the copy's time is known.
        let mut restore = crate::transcripts::read_restored(&w.dir).unwrap();
        assert_eq!(swept_jobs(&w.dir, &restore), HashSet::from([(job(1), a.clone()), (job(4), b.clone()), (job(5), a.clone())]));
        restore.copy_at = 0;
        assert_eq!(swept_jobs(&w.dir, &restore), HashSet::from([(job(5), a.clone())]));
        // Not whole: every job is told of, never none.
        std::fs::write(w.dir.join("sandbox-job-journal.json"), "{").unwrap();
        std::fs::remove_file(w.dir.join("sandbox-active-jobs.json")).unwrap();
        assert!(swept_jobs(&w.dir, &restore).is_empty());
    }

    /// Never told what a rollback undid: a contact's conversation (it may
    /// say it to them), the hub's own hidden worker, and a thread of an
    /// archived project.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn no_contact_hidden_worker_or_archived_project_is_told() {
        let mut w = World::new("hears").await;
        let mut threads = Vec::new();
        for title in ["A line's", "A contact's", "A hidden worker", "Any other"] {
            threads.push(w.thread(title).await);
        }
        let other = made(w.ok(w.me.clone(), "project.create", json!({ "name": "Done with" })).await);
        threads.push(made(w.ok(w.me.clone(), "thread.create", json!({ "project": other, "title": "In it" })).await));
        let copy = w.copied();
        for (n, thread) in threads.iter().enumerate() {
            w.post(thread, &format!("lost {n}")).await;
        }
        w.rolled_back("r1", &copy);
        let live = w.dir.join("record.db");
        let contact = "ctc_01JD00000000000000000000E1";
        for (thread, field, to) in [
            (&threads[0], "$.origin", json!({ "kind": "channel", "channel": "sms", "contact": contact })),
            (&threads[1], "$.assistant", json!({ "session_context": "message_assistant", "contact_id": contact, "contact_name": "Eve", "contact_tier": "trusted", "line": "sms" })),
            (&threads[2], "$.origin", json!({ "kind": "hub", "why": "Hive check-in", "hidden": true })),
        ] {
            w.raw(&live, "UPDATE r_thread SET body = json_set(body, ?1, json(?2)) WHERE id = ?3", rusqlite::params![field, to.to_string(), thread]);
        }
        w.raw(&live, "UPDATE r_project SET body = json_set(body, '$.state', 'archived') WHERE id = ?1", [&other]);
        let row = |id: &String| {
            let id = id.clone();
            w.record.read(move |store| store.find::<Thread>(&id))
        };
        assert!(crate::stale_work::contact_owned(&row(&threads[0]).await.unwrap().unwrap()) && row(&threads[2]).await.unwrap().unwrap().origin.is_hidden_hub(), "the premise");
        w.reconcile().await;
        assert!(w.put_right("r1").await);
        let mut told = Vec::new();
        for thread in &threads {
            told.push(w.told(thread).await.len());
        }
        assert_eq!(told, [0, 0, 0, 1, 0]);
    }

    /// While part of what was kept cannot be read, the boards are moved past
    /// what could be and nobody is told: each thread is told once, of all of
    /// it, at the start that reads it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn nobody_is_told_part_of_what_was_undone_while_the_rest_may_yet_be_read() {
        let mut w = World::new("passing").await;
        let a = w.thread("A").await;
        let copy = w.copied();
        let lost = w.post(&a, "lost").await;
        let aside = w.rolled_back("r1", &copy);
        // The rollback was resumed: a second folder, its record held by
        // another for now.
        let second = w.dir.join("backups/second");
        std::fs::create_dir_all(&second).unwrap();
        Connection::open(aside.join("record.db")).unwrap().execute("VACUUM INTO ?1", [second.join("record.db").to_str().unwrap()]).unwrap();
        w.also(&second, &a, "wiki.written", "wk_1", json!({ "slug": "ops/second" }));
        std::fs::write(w.last(), json!({ "result": "rolled_back", "rollback_id": "r1", "kept_folders": [aside, second] }).to_string()).unwrap();
        let held = Connection::open(second.join("record.db")).unwrap();
        held.execute_batch("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE;").unwrap();
        w.reconcile().await;
        assert_eq!(w.head().await, lost, "a seq is never given twice, whatever else waits");
        assert!(w.told(&a).await.is_empty() && !w.put_right("r1").await);

        drop(held);
        w.restart();
        w.reconcile().await;
        let told = w.told(&a).await;
        let [text] = told.as_slice() else { panic!("{told:?}") };
        assert!(text.contains(&format!("#{lost} in")) && text.contains("`ops/second`"), "{text}");
        assert!(w.put_right("r1").await);
    }

    /// A lock, or a folder read-only for now, may pass; a damaged file does
    /// not.
    #[test]
    fn what_may_pass_is_read_again() {
        let failed = |code| Unread::sql(Path::new("record.db"), &rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(code), None)).passing;
        assert!(failed(rusqlite::ffi::SQLITE_BUSY) && failed(rusqlite::ffi::SQLITE_READONLY) && !failed(rusqlite::ffi::SQLITE_CORRUPT));
    }

    /// The copy a hub that moved left behind is left as it is.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_demoted_hub_puts_nothing_right() {
        let mut w = World::new("demoted").await;
        let a = w.thread("A").await;
        let copy = w.copied();
        w.post(&a, "lost").await;
        w.rolled_back("r1", &copy);
        w.ok(w.me.clone(), "workspace.move_hub", json!({ "dest": { "kind": "new", "mode": "standalone" }, "digest": format!("sha256:{}", "ab".repeat(32)) })).await;
        w.record.hub("demoted:e1", Command::HubDemoted(pill_proto::command::HubDemoted { to: "a new machine".into(), export_id: "e1".into() })).await.unwrap();
        for _ in 0..2 {
            assert!(w.record.is_demoted());
            w.reconcile().await;
            assert!(!w.put_right("r1").await && w.head().await == 0 && w.told(&a).await.is_empty());
            w.restart();
        }
    }

    /// The hub's own start puts a rollback right; a shadow one on the same
    /// folder does not, nor one refused for a move that is not under way.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_hub_puts_a_rollback_right_as_it_starts() {
        let mut w = World::new("start").await;
        let a = w.thread("A").await;
        let copy = w.copied();
        let lost = w.post(&a, "lost").await;
        w.rolled_back("r1", &copy);
        // The hub's start opens the record itself.
        w.record = Record::stopped();
        let mut config = crate::Config::at(&w.dir);
        config.move_token = Some("of no move".into());
        let Err(why) = crate::Hub::start(config, w.clock.clone()).await else { panic!("it started") };
        assert!(why.contains("the move here was not finished"), "{why}");
        let written = Connection::open(w.dir.join("record.db")).unwrap().query_row("SELECT (SELECT COUNT(*) FROM rollback_reconciled) + (SELECT COUNT(*) FROM board_seq_floor)", [], |row| row.get::<_, i64>(0)).unwrap();
        assert_eq!(written, 0, "a start refused writes nothing");
        for shadow in [true, false] {
            let mut config = crate::Config::at(&w.dir);
            config.shadow = shadow;
            let hub = crate::Hub::start(config, w.clock.clone()).await.unwrap();
            let (project, wake) = (w.project.parse::<ProjectId>().unwrap(), format!("rollback:r1:wake:{a}"));
            let found = hub.record.read(move |store| Ok((store.board_head(&project)?, store.rollback_reconciled("r1")?))).await.unwrap();
            hub.stop().await;
            assert_eq!(found, if shadow { (0, false) } else { (lost, true) }, "shadow: {shadow}");
            let told = Connection::open(w.dir.join("record.db")).unwrap().query_row("SELECT COUNT(*) FROM events WHERE kind = 'thread.message_queued' AND cause = ?1", [wake], |row| row.get::<_, i64>(0)).unwrap();
            assert_eq!(told, i64::from(!shadow), "shadow: {shadow}");
        }
    }

    /// The failed run's databases are read with what is only in their log,
    /// which is left as it was.
    #[test]
    fn a_kept_database_is_read_with_its_log_and_left_as_it_is() {
        let dir = std::env::temp_dir().join(format!("pill-hub-rollback-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("kept")).unwrap();
        let live = Connection::open(dir.join("a.db")).unwrap();
        live.execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1);").unwrap();
        for file in ["a.db", "a.db-wal"] {
            std::fs::copy(dir.join(file), dir.join("kept").join(file)).unwrap();
        }
        let bytes = || ["a.db", "a.db-wal"].map(|file| std::fs::read(dir.join("kept").join(file)).unwrap());
        let before = bytes();
        let conn = open_failed_sqlite(&dir.join("kept/a.db")).unwrap();
        assert_eq!(conn.query_row("SELECT n FROM t", [], |row| row.get::<_, i64>(0)).unwrap(), 1);
        assert!(conn.execute("INSERT INTO t VALUES (2)", []).is_err());
        drop(conn);
        assert!(bytes() == before);
        assert!(open_failed_sqlite(&dir.join("kept/none.db")).is_err() && !dir.join("kept/none.db").exists(), "none is made");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn lost(cause: &str, kind: &str, row: &str, detail: Value) -> Lost {
        Lost::of(Some(cause.into()), kind.into(), row, &detail)
    }

    /// A notice names each write once, by what its thread calls it, the
    /// board's and the items' first, and is held to its bounds.
    #[test]
    fn a_notice_names_what_was_lost_and_is_bounded() {
        let restore = HubRestored { id: "r1".into(), at: 1_800_000_060_000, copy_at: 0 };
        let few = [
            lost("c1", "thread.registered", "thr_1", json!({})),
            lost("c2", "wiki.written", "wk_1", json!({ "slug": "ops/`run`\nbook" })),
            lost("c3", "thread.message_queued", "thr_hive", json!({})),
            lost("c3", "item.held", "itm_1", json!({})),
            lost("c4", "thread.message_queued", "thr_2", json!({})),
            lost("c5", "board.channel_created", "bch_1", json!({ "path": "a" })),
            lost("c5", "board.posted", "bpo_1", json!({ "seq": 7, "path": "a" })),
            lost("c6", "wiki.written", "wk_1", json!({ "slug": "ops/`run`\nbook" })),
        ];
        let none = HashSet::new();
        let text = notice(&restore, &few, &none).unwrap();
        assert!(text.contains("before 2027-01-15"), "{text}");
        let list: Vec<&str> = text.lines().filter(|line| line.starts_with("- ")).collect();
        assert_eq!(list, ["- board messages posted: #7 in `a`", "- items handed on or held: `itm_1`", "- wiki pages written: `ops/runbook`", "- messages sent to threads: `thr_2`", "- thread registrations: `thr_1`"]);
        assert_eq!(notice(&restore, &[], &none), None);

        let long = "x".repeat(500);
        for detail in [json!({}), json!({ "path": long })] {
            let many: Vec<Lost> = (1..=500).map(|n| { let mut detail = detail.clone(); detail["seq"] = json!(n); lost(&format!("c{n}"), "board.posted", "bpo", detail) }).collect();
            let text = notice(&restore, &many, &none).unwrap();
            let named = text.matches('#').count();
            assert!(text.len() < 2_048 && (10..=NAMED_MOST).contains(&named) && text.contains(&format!("\n- and {} more", 500 - named)), "{} bytes: {text}", text.len());
        }

        // Every one lost given again: held to its bounds all the same.
        let project = "prj_01JD0000000000000000000001";
        let many: Vec<Lost> = (1..=500).map(|n| lost(&format!("c{n}"), "board.posted", "bpo", json!({ "project": project, "seq": 1_000_000 + n, "path": long }))).collect();
        let again = many.iter().filter_map(|l| l.post.clone()).collect();
        let text = notice(&restore, &many, &again).unwrap();
        assert!(text.contains("#1000010 and 490 more. Do NOT reply"), "{text}");
        assert!(text.len() < 2_048, "{} bytes", text.len());
        // Only this board's: the same seq of another's is not it.
        let elsewhere = HashSet::from([("prj_01JD0000000000000000000002".parse().unwrap(), 1_000_001)]);
        assert!(notice(&restore, &many, &elsewhere).unwrap().contains("a reply to it is refused"));
    }

    /// Of all one command appended, what is nearest its point is told; what
    /// is told of a command that did nothing else is told.
    #[test]
    fn a_command_is_told_by_its_point() {
        let restore = HubRestored { id: "r1".into(), at: 1_800_000_060_000, copy_at: 0 };
        let lines = |of: &[(&str, &str, Value)]| {
            let lost: Vec<Lost> = of.iter().filter(|of| quiet(of.0) || told(of.0, &of.2)).map(|(kind, row, detail)| lost("c1", kind, row, detail.clone())).collect();
            notice(&restore, &lost, &HashSet::new()).map(|text| text.lines().filter_map(|line| line.strip_prefix("- ").map(str::to_owned)).collect::<Vec<_>>()).unwrap_or_default()
        };
        let none = || json!({});
        let sent = || json!({ "message": "01JD0000000000000000000009" });
        let woke = || json!({ "message": "board:bwt_1:prj_1:01JD0000000000000000000009" });
        // A decision on two items' overlap, alone and with what else it did.
        assert_eq!(lines(&[("item.overlap", "itm_1", none()), ("outcome.plan_changed", "out_1", none())]), ["item overlaps decided: `itm_1`"]);
        for (kind, said) in [("item.filed", "items filed: `itm_1`"), ("item.dropped", "item.dropped: `itm_1`"), ("item.waits", "item.waits: `itm_1`")] {
            assert_eq!(lines(&[(kind, "itm_1", none()), ("item.overlap", "itm_1", none()), ("item.overlap", "itm_2", none())]), [said]);
        }
        // A message, and what it did to the thread it went to.
        for kind in ["thread.message_queued", "thread.steered"] {
            assert_eq!(lines(&[("thread.unarchived", "thr_2", none()), ("thread.renamed", "thr_2", none()), ("thread.helper_wait_set", "thr_1", none()), (kind, "thr_2", sent()), ("thread.registered", "thr_2", none())]), ["messages sent to threads: `thr_2`"]);
            // The hub's own, on a watch the write woke: of a mark, or of a
            // message posted.
            let watch = [("wake.set", "wak_1", none()), (kind, "thr_2", woke()), ("board.woke", "bwt_1", none()), ("board.watch_removed", "bwt_1", none())];
            let beside = |point: &'static str| lines(&std::iter::once((point, "bpo_1", json!({ "seq": 7 }))).chain(watch.iter().cloned()).collect::<Vec<_>>());
            assert_eq!(beside("board.acked"), Vec::<String>::new());
            assert_eq!(beside("board.posted"), ["board messages posted: #7"]);
        }
        // A registration, which names its thread, and a name, which its
        // registration follows; one written as a thread is made.
        let followed = || json!({ "renamed": true });
        assert_eq!(lines(&[("thread.renamed", "thr_1", none()), ("thread.registered", "thr_1", none())]), Vec::<String>::new());
        assert_eq!(lines(&[("thread.renamed", "thr_1", none()), ("thread.registered", "thr_1", followed())]), ["threads renamed: `thr_1`"]);
        assert_eq!(lines(&[("thread.registered", "thr_2", none()), ("thread.created", "thr_2", none())]), ["threads started: `thr_2`"]);
        // Each done for itself.
        for (kind, said) in [("thread.renamed", "threads renamed: `x`"), ("thread.helper_wait_set", "waits on helpers set: `x`"), ("wake.set", "wakes set: `x`"), ("board.watch_removed", "board.watch_removed: `x`")] {
            assert_eq!(lines(&[(kind, "x", none())]), [said]);
        }
        assert_eq!(lines(&[("thread.registered", "x", none())]), Vec::<String>::new(), "registrations alone wake nobody");
        assert_eq!(lines(&[("thread.helper_wait_set", "thr_1", none()), ("thread.resume_queued", "thr_1", none())]), ["waits on helpers set: `thr_1`"]);
        // The queue's own move, beside the message that made it, and its own
        // cancel, beside what let the wait go.
        assert_eq!(lines(&[("queue.moved", "thread:thr_2", json!({ "person_waiting": true })), ("thread.message_queued", "thr_2", sent())]), ["messages sent to threads: `thr_2`"]);
        assert_eq!(lines(&[("queue.cancelled", "thread:thr_2", json!({ "why": "it was archived" })), ("thread.archived", "thr_2", none())]), ["thread.archived: `thr_2`"]);
        // A job stopped before it started, and the item parked on its end.
        assert_eq!(lines(&[("job.ended", "job_1", none()), ("item.woken", "itm_1", none())]), Vec::<String>::new());
        // A helper that settled as the last it had out went, and what went.
        for (kind, said) in [("job.ended", None), ("wake.cancelled", Some("wake.cancelled: `x`")), ("board.watch_removed", Some("board.watch_removed: `x`"))] {
            assert_eq!(lines(&[(kind, "x", none()), ("thread.helper_ended", "thr_1", none()), ("thread.resume_queued", "thr_2", none())]), Vec::from_iter(said), "{kind}");
        }
        // A place in line, by who waits and what for.
        let printer = || json!({ "waits_for": { "kind": "resource", "resource": "res_1" } });
        assert_eq!(lines(&[("queue.entered", "job:job_1", printer())]), ["threads or jobs put in line for a resource: `job_1` for `res_1`"]);
    }

    #[test]
    fn only_a_write_its_thread_would_do_again_is_told() {
        for kind in ["board.posted", "board.labeled", "item.held", "item.closed", "item.joined", "item.overlap", "wait.added", "wait.removed", "job.asked", "wiki.written", "ask.raised", "thread.registered", "item.dispatched", "queue.cancelled", "queue.run_next", "a.kind_of_a_newer_build"] {
            assert!(told(kind, &json!({})), "{kind}");
        }
        for kind in ["board.acked", "item.renewed", "wait.opened", "thread.turn_ended", "hive.told", "job.ended", "queue.entered", "queue.admitted", "thread.resume_queued", "thread.helper_ended"] {
            assert!(!told(kind, &json!({})), "{kind}");
        }
        assert!(told("queue.moved", &json!({ "to": { "kind": "resource", "resource": "res_1" } })) && !told("queue.moved", &json!({ "person_waiting": true })));
        assert!(!told("queue.cancelled", &json!({ "why": "the thread no longer waits" })));
        assert!(told("queue.entered", &json!({ "waits_for": { "kind": "resource", "resource": "res_1" } })) && !told("queue.entered", &json!({ "waits_for": { "kind": "role", "role": "rol_1" } })));
    }
}
