//! What a rollback of the hub's databases undid, put right as the hub
//! starts again. When an update fails, the watchdog puts the databases back
//! to the copy made before it and keeps the failed run's aside
//! (`<data>/backups/failed-*`): what was written in between, and answered as
//! done, is in those alone. Three things follow for `record.db`:
//!
//! - a board seq given out in between would be given again, to a message of
//!   another thread, and a reply to the lost one would land there. Each
//!   board goes on past the last seq the failed run gave
//!   (`SqliteStore::advance_board_seq_floors`);
//! - a revision given out in between would be given again, and a client that
//!   has it would be told only what changed after it, keeping rows that are
//!   gone for good. The record goes on past them all, and they are noted as
//!   dead: a client at one takes everything afresh
//!   (`SqliteStore::record_rollback_rev_gap`);
//! - a thread that wrote in between goes on as if it had. Each is told once
//!   what is gone.
//!
//! The kept databases are found and opened by [`failed_folders_for`] and
//! [`open_failed_sqlite`], whichever of them is asked about. What a rollback
//! undid of sandbox jobs is `Jobs::sweep`'s to put right, from notes kept
//! outside the databases: a thread it tells of one is not told of it here
//! too ([`swept_jobs`]).
//!
//! An update may fail again before any hub started whole after the first
//! rollback, or while a build that puts nothing right ran. So each rollback
//! the watchdog still names is put right, not the last alone, and each noted
//! by itself. One put right after the copy a later one put back was made is
//! put right again: the floors it set, the notices it sent and the note that
//! it was went with that later one. Nobody is told of any before the record
//! is past what all of them lost ([`reconcile`]).
//!
//! The watchdog names more of them
//! ([`pill_watchdog::EARLIER_RESTORES_MOST`]) than it keeps the databases of:
//! the newest [`pill_watchdog::KEEP_FAILED`], and fewer on a disk short of
//! room. Of one whose databases are gone the revisions are dead all the same
//! (the record goes on far past them, [`dead_revs`]), but the board seqs it
//! gave out may be given again, and its threads are not told. That takes a
//! row of rollbacks that long with no hub started whole between them.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};

use pill_proto::command::ThreadText;
use pill_proto::wire::HubRestored;
use pill_proto::{Actor, Command, Millis, Project, ProjectId, ProjectState, Revision, Thread, ThreadId, ThreadState};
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

/// How far past the record's revision it goes on where what the failed run
/// gave out is not known, as it never will be, or still is not a day later
/// ([`Undone::revs_unread`]): past any revision it can have reached by
/// what it wrote. It may have gone on so far itself, for a rollback before
/// it: so it is so far for each rollback the watchdog still names
/// ([`dead_revs`]).
const UNREAD_REV_FLOOR_JUMP: u64 = 1_000_000;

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

/// Says in the log what a rollback did not put back, and which snapshots are
/// kept for it, by `<data>/upgrade/last.json`: at every start until an update
/// goes through, as the watchdog may delete them from then on. A
/// `last.json` that cannot be read is said too, never taken for a clean one.
/// Answers what was left. Only a look, so it may come before anything is
/// opened: a database not put back may be the record itself.
pub(crate) fn say_left(data: &Path) -> Option<pill_watchdog::RollbackLeft> {
    let (left, said) = look_left(data)?;
    eprintln!("pill-hub: warning: {said}");
    left
}

/// What [`say_left`] would say of the hub's folder `data`, for a person who
/// makes a workspace in it: its record may be one a rollback did not put
/// back. With paths and OS errors, so for whoever is at this machine alone.
pub fn left_warning(data: &Path) -> Option<String> {
    look_left(data).map(|(_, said)| said)
}

/// What a rollback left in `data`, and the words for it: the words alone
/// where `last.json` cannot be read, and None where nothing was left.
fn look_left(data: &Path) -> Option<(Option<pill_watchdog::RollbackLeft>, String)> {
    match pill_watchdog::last_said(data) {
        Ok(last) => {
            let left = pill_watchdog::rollback_left(&last)?;
            let said = left_words(&left, last["to"].as_str().unwrap_or_default(), data);
            Some((Some(left), said))
        }
        Err(err) => Some((None, format!("whether the last rollback put every database back is not known: {err}"))),
    }
}

/// What [`say_left`] says of `left` in the hub's folder `data`, the last
/// update having been to `to`. Only a snapshot that is there is one to copy,
/// from where it is.
fn left_words(left: &pill_watchdog::RollbackLeft, to: &str, data: &Path) -> String {
    let mut said = if left.problems.is_empty() {
        "an earlier rollback did not finish cleanly".to_owned()
    } else {
        let what = if left.databases_failed() { "did not put every database back" } else { "did not finish cleanly" };
        format!("the rollback of the update to {to} {what}: {}", left.problems.join("; "))
    };
    let (kept, gone) = left.kept_and_gone(data);
    let kept: Vec<&Path> = kept.iter().map(PathBuf::as_path).collect();
    let named = |dirs: &[&Path]| dirs.iter().map(|dir| dir.display().to_string()).collect::<Vec<_>>().join(", ");
    if !kept.is_empty() {
        said += &format!(". The databases from before the update are in {}: copy them somewhere safe before the next update, which may delete them", named(&kept));
    }
    if !gone.is_empty() {
        said += &format!(". A copy of the databases was kept for it, and is not there any more: {}", named(&gone));
    }
    said
}

/// The folders the rollback `rollback_id` moved the failed run's databases
/// to, oldest first, as `<data>/upgrade/last.json` names them
/// ([`pill_watchdog::rollback_last`]): several where it was cut short and
/// resumed. That file is written over by every update after it: where it is
/// missing or of another, as `restored.json` names them, which keeps the
/// rollbacks before the last ([`pill_watchdog::restored_marker`]). Beside
/// them, why any that is named cannot be looked in: only those made are, so
/// one that is not there was taken away since. An error where neither file
/// names any.
pub(crate) fn failed_folders_for(data: &Path, rollback_id: &str) -> Result<(Vec<PathBuf>, Vec<Unread>), Unread> {
    let named = folders_last_said(data, rollback_id).or_else(|last| {
        folders_restored_said(data, rollback_id).map_err(|restored| match (last.passing, restored.passing) {
            (false, true) => restored,
            (true, _) => last,
            // `last.json` is of the last rollback alone: that it is of
            // another says nothing of why this one's are not found.
            _ => Unread::lasting(format!("{}; {}", last.why, restored.why)),
        })
    })?;
    let (mut folders, mut gone) = (Vec::new(), Vec::new());
    for dir in named {
        match std::fs::metadata(&dir) {
            Ok(found) if found.is_dir() => folders.push(dir),
            Ok(_) => gone.push(Unread::lasting(format!("{} is no folder", dir.display()))),
            Err(err) => gone.push(Unread::io(&dir, &err)),
        }
    }
    Ok((folders, gone))
}

/// [`failed_folders_for`], by `restored.json`. One an older watchdog wrote
/// names none.
fn folders_restored_said(data: &Path, rollback_id: &str) -> Result<Vec<PathBuf>, Unread> {
    let path = pill_watchdog::restored_path(data);
    let bytes = std::fs::read(&path).map_err(|err| Unread::io(&path, &err))?;
    let said: Value = serde_json::from_slice(&bytes).map_err(|err| Unread::lasting(format!("{}: {err}", path.display())))?;
    let of = pill_watchdog::parse_restores(&said).into_iter().find(|restore| restore.rollback_id == rollback_id);
    of.map(|restore| restore.kept_folders)
        .filter(|folders| !folders.is_empty())
        .ok_or_else(|| Unread::lasting(format!("{} names no folder of rollback {rollback_id}", path.display())))
}

/// [`failed_folders_for`], by `last.json`.
fn folders_last_said(data: &Path, rollback_id: &str) -> Result<Vec<PathBuf>, Unread> {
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
    let kept: Vec<PathBuf> = kept.into_iter().filter_map(Value::as_str).map(PathBuf::from).collect();
    if kept.is_empty() {
        return Err(Unread::lasting(format!("{} names no folder of rollback {rollback_id}", path.display())));
    }
    Ok(kept)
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
    /// The revisions undone; none where no kept record wrote any.
    revs: Option<LostRevs>,
    /// A kept record's revisions are not known, and are waited for no more:
    /// they never will be, or are not yet though the rollback is long ago
    /// ([`inspect_failed_records`]).
    revs_unread: bool,
    /// A kept record's revisions are not known yet: they may be at the next
    /// start.
    revs_waiting: bool,
    /// The last revision the record has from when the copy put back was
    /// made: no kept record shares a later one. None where that is not known,
    /// nor asked: where [`Undone::revs`] says what they share.
    copied: Option<Revision>,
    /// The dead revisions kept records had noted, of rollbacks before this
    /// one, that the record has not: they went with the failed run.
    forgotten: Vec<Noted>,
    /// More was undone than was looked at ([`EVENTS_MOST`]).
    cut: bool,
    /// What could not be read.
    unread: Vec<Unread>,
}

impl Undone {
    /// Something could not be read. Said once, however many reads it is in
    /// the way of. Answers whether it never will be.
    fn unread(&mut self, unread: Unread) -> bool {
        let lasting = !unread.passing;
        if !self.unread.iter().any(|said| said.why == unread.why && said.passing == unread.passing) {
            self.unread.push(unread);
        }
        lasting
    }

    /// As [`Undone::unread`], of what says which revisions were lost.
    fn revs_unread(&mut self, unread: Unread) {
        if self.unread(unread) {
            self.revs_unread = true;
        } else {
            self.revs_waiting = true;
        }
    }
}

/// A row of `rollback_rev_gaps`.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Noted {
    rollback_id: String,
    restored: Revision,
    floor: Revision,
    at: Millis,
}

/// What went wrong reading a kept record beside the record: which of the two
/// it was.
enum Broke {
    Kept(rusqlite::Error),
    Live(rusqlite::Error),
}

impl From<rusqlite::Error> for Broke {
    fn from(err: rusqlite::Error) -> Broke {
        Broke::Kept(err)
    }
}

impl Broke {
    fn unread(&self, kept: &Path, live: &Path) -> Unread {
        match self {
            Broke::Kept(err) => Unread::sql(kept, err),
            Broke::Live(err) => Unread::sql(live, err),
        }
    }
}

/// The revisions of kept records that the record does not have.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct LostRevs {
    /// The last revision they and the record share.
    common: Revision,
    /// The last one they reached.
    highest: Revision,
}

/// The revisions to note as dead ([`Record::record_rollback_rev_gap`]) of a
/// rollback that lost `revs` (`unread`: and more, not known), the record
/// being at `now`: those after the first answered and before the second.
/// Where none is known to be lost, those after `copied`, the last the record
/// can share with the failed run. Past `now` too: where a build before this
/// one wrote the record since, it gave the lost ones again, and whose a
/// client has cannot be told. None where none was lost, or what is `noted`
/// for the rollback says it all: a start cut short after that has written
/// past it since.
///
/// One noted far enough on, but from later than the last they share, is only
/// widened down to that, and the record goes no further: it went past all
/// that was lost as that was noted. A build that measured it from where the
/// record then was noted it so; and what they share is found earlier than it
/// was once the events it was found by are compacted.
///
/// `among`: how many rollbacks the watchdog names, this one included, and
/// `began`: where the record was before any of them was gone past. Not known,
/// it goes on [`UNREAD_REV_FLOOR_JUMP`] for each of those from there, however
/// far it went for the others: so the run after `n` rollbacks begins no
/// further than `n` of them on (but for what the runs wrote, less than one),
/// and one more rollback is past all that run gave.
fn dead_revs(revs: Option<LostRevs>, unread: bool, copied: Revision, now: Revision, noted: Option<(Revision, Revision)>, began: Revision, among: usize) -> Option<(Revision, Revision)> {
    if revs.is_none() && !unread {
        return None;
    }
    let on = |from: Revision, jumps: usize| Revision(from.0.saturating_add(UNREAD_REV_FLOOR_JUMP.saturating_mul(jumps as u64)));
    let shared = revs.map_or(copied, |lost| lost.common).min(now);
    let far_enough = noted.filter(|(restored, floor)| {
        revs.is_none_or(|lost| *floor > lost.highest)
            // Not known: as far past the last known to be lost, and past
            // where it began, as it goes below.
            && (!unread || (*floor >= on(*restored, among) && revs.is_none_or(|lost| *floor >= on(lost.highest, 1))))
    });
    if let Some((restored, floor)) = far_enough {
        return (restored > shared).then_some((shared, floor));
    }
    let mut floor = Revision(revs.map_or(now, |lost| lost.highest.max(now)).0.saturating_add(1));
    if unread {
        floor = floor.max(on(began, among)).max(revs.map_or(Revision::ZERO, |lost| on(lost.highest, 1)));
    }
    Some((shared, floor))
}

/// The sandbox jobs undone by `restore` that `Jobs::sweep` tells a thread
/// of, each with that thread: by the notes it goes by, and as it does
/// (`Jobs::undone_jobs`). It sweeps once, for the `last` restore, and with
/// it for those before that were never swept for: the journal's jobs only
/// where the last copy's time is known, and none of an earlier restore
/// whose own is not, but where the last's is not either (then every job
/// noted to run is told of). None at all where the last is too long ago at
/// `now` for the sweep to look (`Jobs::rollback_to_reconcile`), as after a
/// clock put back since the one before it. Notes that cannot be read name
/// none: a thread told twice of a job is better than one never told.
fn swept_jobs(data: &Path, restore: &HubRestored, last: &HubRestored, now: Millis) -> HashSet<(String, String)> {
    if last.recent_at(now).is_none() || (restore.copy_at <= 0 && last.copy_at > 0) {
        return HashSet::new();
    }
    let unread = |err: String| eprintln!("pill-hub: the notes of sandbox jobs could not be read, so those rollback {} undid are told of with the rest: {err}", restore.id);
    let journaled = crate::sandboxes::JobRollbackJournal::new(data.join("sandbox-job-journal.json")).jobs_to_begin_with().map_err(unread).unwrap_or_default();
    let running = crate::sandboxes::ActiveJobs::new(data.join("sandbox-active-jobs.json")).try_all().map_err(unread).unwrap_or_default();
    let mut swept: HashSet<(String, String)> = running
        .into_iter()
        .filter_map(|job| {
            let wakes = job.notify_thread.or_else(|| journaled.get(&job.job)?.notify_thread.clone())?;
            Some((job.job, wakes))
        })
        .collect();
    if restore.copy_at > 0 && last.copy_at > 0 {
        swept.extend(journaled.into_values().filter_map(|job| Some((job.job, job.notify_thread?))));
    }
    swept
}

/// Reads what `restore` undid of the record at `live`, as it was put back:
/// from every kept copy of it, whatever can be. The boards' seqs and the
/// revisions alone unless `writes_at` says what time it is now, which what is
/// left to the sweep goes by. `last`: the last restore, which may be this one
/// ([`swept_jobs`]).
///
/// `writes_at` is none for a restore too long ago for anybody to be told of
/// it ([`HubRestored::recent_at`]: a day). From then on revisions that may
/// yet be read are waited for no more ([`Undone::revs_unread`]): while they
/// are, the record gives the lost ones out again, and a read may fail so for
/// good (a folder this hub may not look in). They are read again at the next
/// start all the same, as the boards' seqs are.
fn inspect_failed_records(data: &Path, live: &Path, restore: &HubRestored, last: &HubRestored, writes_at: Option<Millis>) -> Undone {
    let rollback_id = &restore.id;
    let record = open_failed_sqlite(live);
    let mut undone = Undone::default();
    let folders = match failed_folders_for(data, rollback_id) {
        Ok((folders, gone)) => {
            for unread in gone {
                undone.revs_unread(unread);
            }
            folders
        }
        Err(err) => {
            undone.revs_unread(err);
            Vec::new()
        }
    };
    let all_there = undone.unread.is_empty();
    let name = live.file_name().unwrap_or_else(|| "record.db".as_ref());
    let swept = writes_at.map(|now| swept_jobs(data, restore, last, now));
    let log = format!("{}-wal", name.to_string_lossy());
    let (mut found, mut apart) = (false, false);
    for dir in &folders {
        let path = dir.join(name);
        match std::fs::metadata(&path) {
            Ok(is) if is.is_file() => found = true,
            // There, for all that is known: never taken for one not kept.
            Err(err) if err.kind() != std::io::ErrorKind::NotFound => {
                found = true;
                undone.revs_unread(Unread::io(&path, &err));
                continue;
            }
            _ => {
                apart |= dir.join(&log).is_file();
                continue;
            }
        }
        let kept = match open_failed_sqlite(&path) {
            Ok(kept) => kept,
            Err(err) => {
                undone.revs_unread(Unread::sql(&path, &err));
                continue;
            }
        };
        let record = match &record {
            Ok(record) => Some(record),
            Err(err) => {
                undone.revs_unread(Unread::sql(live, err));
                None
            }
        };
        match record.map_or(Ok(None), |record| inspect_revs(&kept, record, &mut undone.forgotten)) {
            // Of several, all that any of them gave out.
            Ok(Some(lost)) => {
                let all = undone.revs.get_or_insert(lost);
                *all = LostRevs { common: all.common.min(lost.common), highest: all.highest.max(lost.highest) };
            }
            Ok(None) => {}
            Err(broke) => undone.revs_unread(broke.unread(&path, live)),
        }
        if let Err(broke) = inspect_one(&kept, record, swept.as_ref(), &mut undone) {
            undone.unread(broke.unread(&path, live));
        }
    }
    // A rollback cut short between the two left them apart, and the log is
    // read only beside its database.
    if apart {
        undone.unread(Unread::lasting(format!("the log of {} was kept apart from it, so a board seq given in that log alone may be given again", name.to_string_lossy())));
        undone.revs_unread = true;
    }
    // One not found in a folder that is gone is said with the folder.
    if !found && all_there {
        undone.revs_unread = true;
        undone.unread(Unread::lasting(format!("no {} was kept of rollback {rollback_id}", name.to_string_lossy())));
    }
    undone.revs_unread |= undone.revs_waiting && writes_at.is_none();
    // Asked only where no kept record says what they share.
    if undone.revs_unread && undone.revs.is_none() {
        undone.copied = record.ok().and_then(|record| rev_copied(&record, restore.copy_at));
    }
    undone
}

/// The last revision `record` has from when a copy of it was made at
/// `copy_at`: what it has from later was written since the copy was put
/// back. None where that time is not known, or it cannot be read.
///
/// An event is from later as its time says, or as one before it does (of
/// those not far before it, [`EVENTS_MOST`]): a clock put back since gives
/// what was written after a time from before. One put back before anything
/// was written since is not seen here.
fn rev_copied(record: &Connection, copy_at: Millis) -> Option<Revision> {
    if copy_at <= 0 {
        return None;
    }
    let mut before = i64::MAX;
    loop {
        let last = record.query_row("SELECT seq, rev FROM events WHERE seq < ?1 AND at <= ?2 ORDER BY seq DESC LIMIT 1", [before, copy_at], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))).optional().ok()?;
        let Some((seq, rev)) = last else { return Some(Revision::ZERO) };
        let later = record.query_row("SELECT MIN(seq) FROM events WHERE seq < ?1 AND seq >= ?2 AND at > ?3", [seq, seq.saturating_sub(EVENTS_MOST as i64), copy_at], |row| row.get::<_, Option<i64>>(0)).ok()?;
        match later {
            Some(later) => before = later,
            None => return Some(Revision(rev.max(0) as u64)),
        }
    }
}

/// The revisions the kept record `failed` gave that `record` does not have;
/// none where it wrote nothing after what they share. Into `forgotten`: the
/// dead ones it had noted that `record` has not, whether or not any is lost.
fn inspect_revs(failed: &Connection, record: &Connection, forgotten: &mut Vec<Noted>) -> Result<Option<LostRevs>, Broke> {
    // The floors rollbacks before left: a record may be at one with no event
    // there. None in a record of a build before them.
    let floors = |conn: &Connection| -> rusqlite::Result<BTreeMap<(String, i64, i64), Millis>> {
        if !conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'rollback_rev_gaps'")?.exists([])? {
            return Ok(BTreeMap::new());
        }
        let mut stmt = conn.prepare("SELECT rollback_id, restored_rev, floor_rev, at FROM rollback_rev_gaps")?;
        let rows = stmt.query_map([], |row| Ok(((row.get(0)?, row.get(1)?, row.get(2)?), row.get(3)?)))?;
        rows.collect()
    };
    let rev = |rev: i64| Revision(rev.max(0) as u64);
    let (theirs, ours) = (floors(failed)?, floors(record).map_err(Broke::Live)?);
    forgotten.extend(theirs.iter().filter(|(gap, _)| !ours.contains_key(gap)).map(|((id, restored, floor), at)| Noted { rollback_id: id.clone(), restored: rev(*restored), floor: rev(*floor), at: *at }));
    // Two lookups, each from the end of an index.
    let last: i64 = failed.query_row("SELECT COALESCE(MAX(seq), 0) FROM events", [], |row| row.get(0))?;
    let written: i64 = failed.query_row("SELECT COALESCE(MAX(rev), 0) FROM events", [], |row| row.get(0))?;
    let highest = theirs.keys().map(|(.., floor)| *floor).fold(written, i64::max);
    // The newest event they share: the record's newest, at the first look,
    // but where a build before this one has written the record since.
    let mut shared = failed.prepare("SELECT 1 FROM events WHERE seq = ?1 AND rev = ?2 AND at = ?3 AND kind = ?4 AND row_id = ?5")?;
    let mut stmt = record.prepare("SELECT seq, rev, at, kind, row_id FROM events WHERE seq <= ?1 ORDER BY seq DESC").map_err(Broke::Live)?;
    let ours_newest_first = stmt.query_map([last], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?, row.get::<_, String>(3)?, row.get::<_, String>(4)?))).map_err(Broke::Live)?;
    let mut common = (0, 0);
    for event in ours_newest_first {
        let event = event.map_err(Broke::Live)?;
        let at = (event.0, event.1);
        if shared.exists(event)? {
            common = at;
            break;
        }
    }
    let (seq, common) = common;
    // A floor both have is one they share where neither had written anything
    // past what they do when it was noted: it was there before the copy was
    // made, or an earlier rollback was put right first thing by the failed
    // run and by this one. Noted after either had, a client at it in one
    // holds what the other never wrote.
    let next = |conn: &Connection| conn.query_row("SELECT rev FROM events WHERE seq > ?1 ORDER BY seq LIMIT 1", [seq], |row| row.get::<_, i64>(0)).optional();
    let apart = [next(failed)?, next(record).map_err(Broke::Live)?].into_iter().flatten().min();
    let both = theirs.keys().filter(|gap| ours.contains_key(gap)).map(|(.., floor)| *floor);
    let common = both.filter(|floor| apart.is_none_or(|rev| *floor < rev)).fold(common, i64::max);
    Ok((highest > common).then(|| LostRevs { common: rev(common), highest: rev(highest) }))
}

/// Reads one kept copy. `swept`: the sandbox jobs left to the sweep; none
/// where only the boards' seqs are asked for. No more than those either
/// without `record`, the record as it is, to tell what it has.
fn inspect_one(conn: &Connection, record: Option<&Connection>, swept: Option<&HashSet<(String, String)>>, undone: &mut Undone) -> Result<(), Broke> {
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
    let (Some(swept), Some(record)) = (swept, record) else { return Ok(()) };
    // What was written after the copy, newest first, down to the last event
    // the record has too. Found so, never by the revision the record opened
    // at: revisions are given again after a rollback, and the record may
    // have been written since (a start cut short, or a run of a build
    // before this one).
    let mut shared = record.prepare("SELECT 1 FROM events WHERE seq = ?1 AND rev = ?2 AND at = ?3 AND kind = ?4 AND row_id = ?5").map_err(Broke::Live)?;
    let mut stmt = conn.prepare("SELECT seq, rev, at, kind, row_id, actor, cause, detail FROM events ORDER BY seq DESC")?;
    let mut rows = stmt.query([])?;
    let mut newest_first: BTreeMap<ThreadId, Vec<Lost>> = BTreeMap::new();
    let mut looked = 0;
    // What the queue let in, each by its command: met before the
    // `resource.taken` that came with it, as the newest are read first.
    let mut let_in: HashSet<(Option<String>, String, String)> = HashSet::new();
    while let Some(row) = rows.next()? {
        let (kind, row_id): (String, String) = (row.get(3)?, row.get(4)?);
        if shared.query_row(rusqlite::params![row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?, kind, row_id], |_| Ok(())).optional().map_err(Broke::Live)?.is_some() {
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
        // A turn moves its thread to where the message it takes says as it
        // starts, under the name of whoever made room for it, and names that
        // `message`: a handoff somebody asked for names none. Told by that,
        // never by a `queue.admitted` beside it: a turn that starts as its
        // thread is let in to a resource has one of the resource's alone,
        // written before this.
        "thread.handed_off" => return detail["message"].is_null(),
        // The queue's own, but for what somebody asked of it: only a
        // resource is waited for by asking for it (any other wait is a
        // turn's), where it has no room, or by a thread of a paused or
        // stopped project whether it has or not; a move says where `to`,
        // and only a cancel nobody asked for says `why`.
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

/// Puts right what the watchdog's restores of the databases (`restores`,
/// the oldest first) undid of the record at `live`, before anything is
/// served from it. Done once for a rollback, as noted in the record; begun
/// again at the next start where something passing was in the way, each
/// thread told once all the same (its notice's command id is the rollback's
/// and its own). One that has to wait holds up none of the others. Never
/// keeps the hub from starting: what cannot be read is said and passed over.
/// Nothing on a `shadow` hub, nor on the copy a hub that moved left behind.
///
/// The record goes on past what every one of them lost before anybody is
/// told of any: what tells them is given revisions too, and names board
/// seqs. The last restore's first, as the record is its copy: the revisions
/// an earlier one lost, noted before, would be taken for ones its failed run
/// did not lose. Told the oldest first, as it went.
///
/// Answers the revision the record went on to, with no event at it: what
/// tells a thread is written after.
pub(crate) async fn reconcile(record: &Record, restores: &[HubRestored], data: &Path, live: &Path, shadow: bool) -> Revision {
    let Some(last) = restores.last().filter(|_| !shadow && !record.is_demoted()) else { return record.revision() };
    let among = Among { last, began: record.revision(), restores: restores.len() };
    let mut ready = Vec::new();
    for restore in restores.iter().rev() {
        ready.extend(go_past(record, restore, &among, data, live).await);
    }
    let past = record.revision();
    for (restore, tells, undone) in ready.into_iter().rev() {
        if tells && !tell(record, restore, undone.writes, undone.posted).await {
            continue;
        }
        if let Err(err) = record.mark_rollback_reconciled(restore.id.clone(), record.now()).await {
            eprintln!("pill-hub: rollback {} was put right, but that could not be noted: {err}", restore.id);
        }
    }
    past
}

/// The restores one is put right among.
struct Among<'a> {
    /// The last of them.
    last: &'a HubRestored,
    /// The record's revision before any was gone past.
    began: Revision,
    /// How many there are.
    restores: usize,
}

/// Moves the record past the board seqs and the revisions `restore` lost.
/// Answers what else it undid, and whether that is told; none where it was
/// put right before, or has to wait for the next start.
async fn go_past<'a>(record: &Record, restore: &'a HubRestored, among: &Among<'_>, data: &Path, live: &Path) -> Option<(&'a HubRestored, bool, Undone)> {
    let id = restore.id.clone();
    match record.rollback_reconciled(id.clone()).await {
        Ok(false) => {}
        Ok(true) => return None,
        Err(err) => {
            eprintln!("pill-hub: whether rollback {id} was put right could not be read, so it is looked at again at the next start: {err}");
            return None;
        }
    }
    // An old one's writes are told to nobody, so they are not looked for.
    let at = record.now();
    let tells = restore.recent_at(at).is_some();
    let (data, live, of, last) = (data.to_path_buf(), live.to_path_buf(), restore.clone(), among.last.clone());
    let mut undone = match tokio::task::spawn_blocking(move || inspect_failed_records(&data, &live, &of, &last, tells.then_some(at))).await {
        Ok(undone) => undone,
        Err(err) => {
            eprintln!("pill-hub: what rollback {id} undid was not read, so it is looked at again at the next start: {err}");
            return None;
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
        if let Err(err) = record.advance_board_seq_floors(std::mem::take(&mut undone.floors).into_iter().collect()).await {
            again = true;
            eprintln!("pill-hub: the boards could not be moved past what rollback {id} undid: {err}");
        }
    }
    again |= !past_revs(record, &id, among, &mut undone).await;
    // Told once, so told whole: not before all of it is read, nor while a
    // lost seq may still be given again.
    (!again).then_some((restore, tells, undone))
}

/// Moves the record past the revisions the rollback `id` lost, and notes
/// them as dead; then those the failed run alone had noted ([`carry_over`]),
/// left for the next start while nothing can be said of its own, which is a
/// day at most where a read is in the way ([`inspect_failed_records`]).
/// False where any is left so, or could not be noted.
async fn past_revs(record: &Record, id: &str, among: &Among<'_>, undone: &mut Undone) -> bool {
    // What could be read is noted though the rest may yet be, as with the
    // boards: the hub writes from here on.
    let now = record.revision();
    // Where the copy's time is not known, the record is at the copy's last
    // where nothing else moved it. Another restore may have: then none is
    // known to be shared, and every client takes everything afresh.
    let copied = undone.copied.unwrap_or(if among.restores == 1 { now } else { Revision::ZERO });
    let of = id.to_owned();
    let gap = match record.read(move |store| store.rollback_rev_gap(&of)).await {
        Ok(noted) => match dead_revs(undone.revs, undone.revs_unread, copied, now, noted, among.began, among.restores) {
            Some((restored, floor)) => match record.record_rollback_rev_gap(id.to_owned(), restored, floor, record.now()).await {
                Ok(at) => {
                    eprintln!("pill-hub: rollback {id}: the revisions between {} and {} are not given again, and the record goes on from {}", restored.0, floor.0, at.0);
                    true
                }
                Err(err) => {
                    eprintln!("pill-hub: the record could not be moved past the revisions rollback {id} undid: {err}");
                    false
                }
            },
            // None known to be lost is not yet none lost, where some could
            // not be read.
            None => noted.is_some() || !undone.revs_waiting,
        },
        Err(err) => {
            eprintln!("pill-hub: the revisions noted of rollback {id} could not be read, so they are looked at again at the next start: {err}");
            false
        }
    };
    gap && carry_over(record, id, std::mem::take(&mut undone.forgotten)).await
}

/// Notes in the record the dead revisions of rollbacks before `id` that only
/// the run it undid had noted, each under its own rollback. Nothing else
/// may: `restored.json` names but so many before the last, and none of their
/// databases need be there still. Never before those of `id` are noted: a
/// floor both records have may count as one they share ([`inspect_revs`]),
/// and a start cut short in between would find fewer lost. False where one
/// could not be noted.
async fn carry_over(record: &Record, id: &str, forgotten: Vec<Noted>) -> bool {
    let mut whole = true;
    for Noted { rollback_id, restored, floor, at } in forgotten {
        match record.record_rollback_rev_gap(rollback_id.clone(), restored, floor, at).await {
            Ok(_) => eprintln!("pill-hub: rollback {id} undid the note of rollback {rollback_id}'s lost revisions, those between {} and {}: noted again", restored.0, floor.0),
            Err(err) => {
                whole = false;
                eprintln!("pill-hub: the lost revisions of rollback {rollback_id}, whose note rollback {id} undid, could not be noted again: {err}");
            }
        }
    }
    whole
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
    use crate::clock::{Clock, ManualClock};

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
        let said = transcripts.said().unwrap();
        // Its `-wal` and `-shm` stay while `said` is open. Were the writer to
        // outlive `said`, it would be the last to close and delete them at
        // some moment after, under whatever copies the folder: so it is
        // waited for here, while `said` is still open.
        transcripts.close();
        Record::open(&dir.join("record.db"), said, clock, tx, false, pill_proto::DEFAULT_REGISTRY_NUDGE_MS, pill_record::DEFAULT_BOARD_SWEEP_MS).unwrap()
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
        /// The failed run's record is open as its files move, so its `-wal`
        /// goes with it, as a killed hub's does: SQLite deletes none beside
        /// a database that is not where it was opened.
        fn rolled_back(&mut self, id: &str, (copy, copy_at): &(PathBuf, Millis)) -> PathBuf {
            let at = self.clock.advance(60_000);
            let aside = pill_watchdog::failed_folder(&self.dir, "0.2.0", at);
            let pending: pill_watchdog::Pending = serde_json::from_value(json!({ "from": "0.1.0", "to": "0.2.0", "swapped": [], "snapshot": copy, "at": copy_at })).unwrap();
            let marked = pill_watchdog::rollback_marker(&pending, "it did not come up", &aside, || id.to_owned());
            pill_watchdog::restore_into(&self.dir, copy, &aside).unwrap();
            let said = pill_watchdog::restored_path(&self.dir);
            let before = std::fs::read(&said).ok().map(|bytes| serde_json::from_slice::<Value>(&bytes).unwrap());
            std::fs::write(&said, pill_watchdog::restored_marker(&marked, at, before.as_ref()).to_string()).unwrap();
            std::fs::write(self.last(), pill_watchdog::rollback_last(&marked, "it did not come up", &[], at).to_string()).unwrap();
            self.restart();
            aside
        }

        /// `restored.json` as a watchdog wrote it before it named the folders.
        fn marker_names_no_folder(&self) {
            let path = pill_watchdog::restored_path(&self.dir);
            let mut said: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            said.as_object_mut().unwrap().remove("kept_folders").unwrap();
            std::fs::write(&path, said.to_string()).unwrap();
        }

        fn last(&self) -> PathBuf {
            self.dir.join("upgrade/last.json")
        }

        /// The hub stopped: every connection to its record is closed as this
        /// returns, as the watchdog finds it once the hub's process ended.
        fn stop(&mut self) {
            std::mem::replace(&mut self.record, Record::stopped()).close();
        }

        fn restart(&mut self) {
            self.stop();
            self.clock.advance(1_000);
            self.record = open(&self.dir, self.clock.clone());
        }

        async fn reconcile_as(&self, shadow: bool) {
            reconcile(&self.record, &crate::transcripts::read_restores(&self.dir), &self.dir, &self.dir.join("record.db"), shadow).await;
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

        fn rev(&self) -> u64 {
            self.record.revision().0
        }

        /// The dead revisions noted, as the ones on either side of them.
        async fn gaps(&self) -> Vec<(u64, u64)> {
            self.record.rollback_rev_gaps().await.unwrap().into_iter().map(|(restored, floor)| (restored.0, floor.0)).collect()
        }

        /// The revision and the cause of each event after `rev`, oldest
        /// first.
        fn since(&self, rev: u64) -> Vec<(u64, String)> {
            let live = Connection::open(self.dir.join("record.db")).unwrap();
            let mut stmt = live.prepare("SELECT rev, COALESCE(cause, '') FROM events WHERE rev > ?1 ORDER BY seq").unwrap();
            let rows = stmt.query_map([rev as i64], |row| Ok((row.get::<_, i64>(0)? as u64, row.get(1)?))).unwrap();
            rows.map(Result::unwrap).collect()
        }

        /// The note that a rollback was put right, lost: as a start cut
        /// short just before it.
        fn unmark(&self) {
            Connection::open(self.dir.join("record.db")).unwrap().execute("DELETE FROM rollback_reconciled", []).unwrap();
        }
    }

    /// itm_01MAWPZNZX29RED78E7YS85MGV: no revision an update that failed
    /// gave out is given again, to the notices of the rollback least of all,
    /// and the lost ones are noted.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_revision_lost_to_a_rollback_is_never_given_again() {
        let mut w = World::new("revs").await;
        let a = w.thread("A").await;
        let copy = w.copied();
        let restored = w.rev();
        for n in 0..3 {
            w.post(&a, &format!("lost {n}")).await;
        }
        let lost = w.rev();
        w.rolled_back("r1", &copy);
        assert_eq!(w.rev(), restored, "the premise: the record forgot them");
        w.reconcile_as(true).await;
        assert_eq!((w.rev(), w.gaps().await), (restored, Vec::new()), "a shadow hub changes nothing");

        let follow = w.record.follow();
        w.reconcile().await;
        let floor = lost + 1;
        assert_eq!(w.gaps().await, [(restored, floor)]);
        assert_eq!(*follow.borrow(), w.record.revision(), "whoever follows the record is told");
        assert_eq!(w.told(&a).await.len(), 1);
        let since = w.since(restored);
        assert_eq!(since[0], (floor + 1, format!("rollback:r1:wake:{a}")), "the notice is written past them");
        w.post(&a, "since").await;
        assert!(w.since(restored).iter().all(|(rev, _)| *rev > floor));

        // Cut short before it was noted as done, and begun again past what
        // was written since: nothing more is dead, and it moves nowhere.
        let at = w.rev();
        w.unmark();
        w.restart();
        w.reconcile().await;
        assert!(w.put_right("r1").await);
        assert_eq!((w.rev(), w.gaps().await), (at, vec![(restored, floor)]));
    }

    /// One rollback after another, to the same copy and to a later one: what
    /// each lost stays dead, though the copy put back forgot the one before.
    /// A failed run that wrote nothing lost none.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn rollbacks_one_after_another_leave_every_lost_revision_dead() {
        let mut w = World::new("chained").await;
        let first = w.copied();
        let restored = w.rev();
        w.rolled_back("r0", &first);
        w.reconcile().await;
        assert!(w.put_right("r0").await);
        assert_eq!((w.rev(), w.gaps().await), (restored, Vec::new()), "nothing was written, so nothing is lost");

        w.thread("Lost to the first").await;
        let lost = w.rev();
        w.rolled_back("r1", &first);
        w.reconcile().await;
        assert_eq!((w.rev(), w.gaps().await), (lost + 1, vec![(restored, lost + 1)]));

        // The same copy again, before anything is written: a client may be
        // at the floor of the first, which only the failed run's record says.
        w.rolled_back("r2", &first);
        assert_eq!((w.rev(), w.gaps().await), (restored, Vec::new()), "the premise");
        w.reconcile().await;
        // The first's is noted again beside it, within what the second lost.
        let both = vec![(restored, lost + 1), (restored, lost + 2)];
        assert_eq!((w.rev(), w.gaps().await), (lost + 2, both.clone()));

        // A copy made at that floor, with no event there, and a run on it
        // that wrote nothing: the floor is both records'.
        let second = w.copied();
        w.rolled_back("r3", &second);
        w.reconcile().await;
        assert!(w.put_right("r3").await);
        assert_eq!((w.rev(), w.gaps().await), (lost + 2, both.clone()));
        w.thread("Lost to the last").await;
        let last = w.rev();
        assert_eq!(last, lost + 3);
        w.rolled_back("r4", &second);
        w.reconcile().await;
        assert_eq!((w.rev(), w.gaps().await), (last + 1, [both, vec![(lost + 2, last + 1)]].concat()));
        w.thread("Kept").await;
        assert_eq!(w.rev(), last + 2);
    }

    /// A rollback put right by a run that was itself rolled back, to a copy
    /// from before it was: what the first lost is noted again, under its own
    /// name, and stays dead.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn dead_revisions_only_the_failed_run_noted_are_noted_again() {
        let mut w = World::new("forgotten").await;
        let first = w.copied();
        let restored = w.rev();
        for n in 0..4 {
            w.thread(&format!("Lost {n}")).await;
        }
        let ghost = w.rev();
        // Put back to a build that notes nothing, and written on past them.
        w.rolled_back("r1", &first);
        for n in 0..9 {
            w.thread(&format!("Since {n}")).await;
        }
        let second = w.copied();
        let at_copy = w.rev();
        // The run of the next update puts r1 right, and fails.
        w.restart();
        w.reconcile().await;
        let noted = (restored, at_copy + 1);
        assert_eq!(w.gaps().await, [noted]);
        w.thread("In the second failed run").await;
        let lost = w.rev();
        w.rolled_back("r2", &second);
        assert!(w.gaps().await.is_empty(), "the premise: the copy forgot it");
        w.reconcile().await;
        assert!(w.put_right("r2").await);
        let both = vec![noted, (at_copy, lost + 1)];
        assert_eq!((w.rev(), w.gaps().await), (lost + 1, both.clone()));
        assert!(ghost > noted.0 && ghost < noted.1, "a client of the first failed run is still told so");
        let named = w.record.read(|store| store.rollback_rev_gap("r1")).await.unwrap();
        assert_eq!(named, Some((Revision(noted.0), Revision(noted.1))));

        // Begun again, nothing more is dead: the floor both have by now is
        // not taken for one from before the copy.
        w.unmark();
        w.restart();
        w.reconcile().await;
        assert_eq!((w.rev(), w.gaps().await), (lost + 1, both));
    }

    /// A read that fails in passing once the failed run's notes are read:
    /// none of them is noted again before this rollback's own lost revisions
    /// are, or the next start would take the floor it noted for one both
    /// records had, and begin its own from there.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn dead_revisions_are_not_noted_again_before_this_rollbacks_own_are() {
        let mut w = World::new("forgotten-passing").await;
        let first = w.copied();
        let restored = w.rev();
        w.thread("Lost").await;
        w.rolled_back("r1", &first);
        for n in 0..3 {
            w.thread(&format!("Since {n}")).await;
        }
        let second = w.copied();
        let at_copy = w.rev();
        w.restart();
        w.reconcile().await;
        let noted = (restored, at_copy + 1);
        assert_eq!(w.gaps().await, [noted]);
        w.thread("In the second failed run").await;
        let lost = w.rev();
        let aside = w.rolled_back("r2", &second);

        // Its events alone are held by another: the notes before them are read.
        let (kept, live) = (aside.join("record.db"), w.dir.join("record.db"));
        let shared = || {
            let conn = Connection::open(format!("file:{}?cache=shared", kept.display())).unwrap();
            conn.execute_batch("PRAGMA wal_autocheckpoint = 0;").unwrap();
            conn
        };
        let (held, reads) = (shared(), shared());
        held.execute_batch("BEGIN; UPDATE events SET at = at;").unwrap();
        let mut undone = Undone::default();
        let Err(broke) = inspect_revs(&reads, &open_failed_sqlite(&live).unwrap(), &mut undone.forgotten) else { panic!("the premise: its events cannot be read") };
        undone.revs_unread(broke.unread(&kept, &live));
        assert!(undone.revs_waiting && !undone.revs_unread, "the premise: it may pass: {:?}", undone.unread);
        assert_eq!(undone.forgotten.len(), 1, "the premise: the note was read");
        let restores = crate::transcripts::read_restores(&w.dir);
        let among = Among { last: restores.last().unwrap(), began: w.record.revision(), restores: restores.len() };
        assert!(!past_revs(&w.record, "r2", &among, &mut undone).await, "it is looked at again");
        assert_eq!((w.rev(), w.gaps().await), (at_copy, Vec::new()));
        held.execute_batch("ROLLBACK").unwrap();
        drop((held, reads));

        w.restart();
        w.reconcile().await;
        assert!(w.put_right("r2").await);
        assert_eq!((w.rev(), w.gaps().await), (lost + 1, vec![noted, (at_copy, lost + 1)]));
    }

    /// One the failed run noted is noted again though that run gave out no
    /// revision the record has not.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn dead_revisions_are_noted_again_though_none_was_lost_since() {
        let mut w = World::new("forgotten-alone").await;
        w.thread("Kept").await;
        let copy = w.copied();
        let at = w.rev();
        let aside = w.rolled_back("r2", &copy);
        w.raw(&aside.join("record.db"), "INSERT INTO rollback_rev_gaps (rollback_id, restored_rev, floor_rev, at) VALUES ('r1', 1, ?1, 7)", [at as i64]);
        w.reconcile().await;
        assert!(w.put_right("r2").await);
        assert_eq!((w.rev(), w.gaps().await), (at, vec![(1, at)]));
    }

    /// Rolled back to a build that puts nothing right, the lost revisions
    /// were given again before this one opens the record: which a client has
    /// cannot be told, so all up to there are dead, and none before.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn revisions_given_again_before_the_record_was_put_right_are_dead_too() {
        for (name, since) in [("again-few", 2), ("again-many", 9)] {
            let mut w = World::new(name).await;
            let copy = w.copied();
            let restored = w.rev();
            for n in 0..5 {
                w.thread(&format!("Lost {n}")).await;
            }
            let lost = w.rev();
            w.rolled_back("r1", &copy);
            for n in 0..since {
                w.thread(&format!("Since {n}")).await;
            }
            let floor = lost.max(w.rev()) + 1;
            w.restart();
            // However long ago it was.
            w.clock.advance(pill_proto::wire::HUB_RESTORE_RECENT_MS);
            w.reconcile().await;
            assert_eq!((w.rev(), w.gaps().await), (floor, vec![(restored, floor)]), "{name}");
        }
    }

    /// What `rollback_rev_gaps` says of one rollback.
    async fn gap_of(w: &World, id: &str) -> Option<(u64, u64)> {
        let of = id.to_owned();
        w.record.read(move |store| store.rollback_rev_gap(&of)).await.unwrap().map(|(restored, floor)| (restored.0, floor.0))
    }

    /// Two updates failed one after the other, with only a build between them
    /// that puts nothing right: what either lost is dead, and nobody is told
    /// of the first in a revision the second lost.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_revisions_of_every_rollback_in_a_row_are_dead_before_anybody_is_told() {
        let mut w = World::new("revs-in-a-row").await;
        let a = w.thread("A").await;
        let copy = w.copied();
        let first = w.rev();
        w.post(&a, "lost").await;
        let lost_first = w.rev();
        w.rolled_back("r1", &copy);
        w.thread("Kept by the build between").await;
        let copy = w.copied();
        let second = w.rev();
        for n in 0..30 {
            w.post(&a, &format!("lost {n}")).await;
        }
        let lost_second = w.rev();
        assert!(lost_first < lost_second, "the premise: a notice right past the first's would be given one of the second's");
        w.rolled_back("r2", &copy);
        w.reconcile().await;

        assert!(w.put_right("r1").await && w.put_right("r2").await);
        let (of_r1, of_r2) = (gap_of(&w, "r1").await.unwrap(), gap_of(&w, "r2").await.unwrap());
        assert_eq!(of_r2, (second, lost_second + 1));
        assert!(of_r1.0 == first && of_r1.1 > lost_first, "{of_r1:?}");
        let floor = of_r1.1.max(of_r2.1);
        let said = w.since(second);
        let mut causes: Vec<_> = said.iter().map(|(_, cause)| cause.clone()).collect();
        causes.dedup();
        assert_eq!(causes, [format!("rollback:r1:wake:{a}"), format!("rollback:r2:wake:{a}")], "the oldest first");
        assert!(said.iter().all(|(rev, _)| *rev > floor), "{said:?}, past {floor}");

        // Cut short before either was noted as done: nothing more is dead.
        let (at, gaps, told) = (w.rev(), w.gaps().await, w.told(&a).await);
        w.unmark();
        w.restart();
        w.reconcile().await;
        assert!(w.put_right("r1").await && w.put_right("r2").await);
        assert_eq!((w.rev(), w.gaps().await, w.told(&a).await), (at, gaps, told));
    }

    /// The failed run of a second update put the first's rollback right, and
    /// so does the record before it can read that run's: both are at one
    /// floor, and hold different things there. A client of the failed run at
    /// it takes everything afresh.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_floor_both_records_noted_apart_is_not_one_they_share() {
        let mut w = World::new("floor-apart").await;
        let copy = w.copied();
        let restored = w.rev();
        for n in 0..9 {
            w.thread(&format!("Lost {n}")).await;
        }
        let floor = w.rev() + 1;
        w.rolled_back("r1", &copy);
        let copy = w.copied();
        w.reconcile().await;
        assert_eq!((w.rev(), w.gaps().await), (floor, vec![(restored, floor)]), "a client of this run is here");
        w.thread("Lost again").await;
        let lost = w.rev();
        let aside = w.rolled_back("r2", &copy);
        // A build that puts nothing right writes on, and the second's cannot
        // be read for now.
        w.thread("Kept").await;
        assert!(w.rev() < floor, "the premise");
        let whole = aside.join("whole.db");
        Connection::open(aside.join("record.db")).unwrap().execute("VACUUM INTO ?1", [whole.to_str().unwrap()]).unwrap();
        for log in ["record.db-wal", "record.db-shm"] {
            let _ = std::fs::remove_file(aside.join(log));
        }
        std::fs::rename(&whole, aside.join("record.db")).unwrap();
        let held = Connection::open(aside.join("record.db")).unwrap();
        held.execute_batch("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE;").unwrap();
        w.restart();
        w.reconcile().await;
        assert_eq!((w.put_right("r1").await, w.put_right("r2").await), (true, false));
        assert_eq!(w.gaps().await, [(restored, floor)], "the premise: noted as the failed run did");

        drop(held);
        w.restart();
        w.reconcile().await;
        assert!(w.put_right("r2").await);
        assert_eq!(gap_of(&w, "r2").await, Some((restored, lost + 1)), "{floor} among them");
    }

    /// What an earlier rollback lost cannot be read, ever: it is dead from
    /// that rollback's own copy on, not from where the record is by now; from
    /// the first revision there is where that copy's time is not known.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn revisions_an_earlier_rollback_lost_unread_are_dead_from_its_own_copy_on() {
        for known in [true, false] {
            let mut w = World::new(&format!("earlier-unread-{known}")).await;
            w.thread("Kept").await;
            let copy = w.copied();
            let first = w.rev();
            w.thread("Lost").await;
            let aside = w.rolled_back("r1", &copy);
            for n in 0..5 {
                w.thread(&format!("Kept by the build between {n}")).await;
            }
            let copy = w.copied();
            let second = w.rev();
            w.thread("Lost too").await;
            let lost = w.rev();
            w.rolled_back("r2", &copy);
            std::fs::remove_dir_all(&aside).unwrap();
            if !known {
                let path = pill_watchdog::restored_path(&w.dir);
                let mut said: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
                said["earlier"][0]["copy_at"] = json!(0);
                std::fs::write(&path, said.to_string()).unwrap();
            }
            w.reconcile().await;
            assert!(w.put_right("r1").await && w.put_right("r2").await);
            // For each of the two the watchdog names.
            let far = second + 2 * UNREAD_REV_FLOOR_JUMP;
            assert_eq!(gap_of(&w, "r1").await, Some((if known { first } else { 0 }, far)), "known: {known}");
            assert_eq!(gap_of(&w, "r2").await, Some((second, lost + 1)), "known: {known}");
            assert_eq!(w.rev(), far);
            // Once.
            w.unmark();
            w.restart();
            w.reconcile().await;
            assert_eq!(w.rev(), far, "known: {known}");
        }
    }

    /// Updates fail in a row, each run of this build, and the databases of
    /// some are gone for good: a failed run that is gone had itself gone on
    /// far past those before it, and the record still goes on past where it
    /// was.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_record_goes_on_past_a_run_gone_that_had_itself_gone_on_far() {
        let mut w = World::new("gone-in-turn").await;
        w.thread("Kept").await;
        let copy = w.copied();
        let restored = w.rev();
        let mut reached = 0;
        for (id, gone) in [("r1", true), ("r2", false), ("r3", true), ("r4", false), ("r5", true), ("r6", true)] {
            for n in 0..3 {
                w.thread(&format!("Lost to {id} {n}")).await;
            }
            reached = reached.max(w.rev());
            let aside = w.rolled_back(id, &copy);
            if gone {
                std::fs::remove_dir_all(&aside).unwrap();
            }
            w.reconcile().await;
            assert!(w.put_right(id).await);
            assert!(w.rev() > reached, "{id}: at {}, and a client may be at {reached}", w.rev());
            // Every one a client may be left at from a run that is gone.
            assert!(w.gaps().await.iter().any(|(from, to)| *from <= restored && *to > reached), "{id}: {:?}", w.gaps().await);
        }
    }

    /// An earlier build noted a rollback that cannot be read as lost from
    /// where the record then was, later than its copy: those between are
    /// noted as dead too.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_gap_noted_from_too_late_is_widened_to_the_copys_last() {
        let mut w = World::new("noted-late").await;
        w.thread("Kept").await;
        let copy = w.copied();
        let restored = w.rev();
        w.thread("Lost").await;
        let aside = w.rolled_back("r1", &copy);
        for n in 0..3 {
            w.thread(&format!("Kept since {n}")).await;
        }
        std::fs::remove_dir_all(&aside).unwrap();
        let late = w.record.revision();
        let floor = Revision(late.0 + UNREAD_REV_FLOOR_JUMP);
        w.record.record_rollback_rev_gap("r1".into(), late, floor, w.clock.now()).await.unwrap();
        w.reconcile().await;
        assert!(w.put_right("r1").await);
        assert_eq!((w.rev(), gap_of(&w, "r1").await), (floor.0, Some((restored, floor.0))), "no further on");
    }

    /// Where the copy's last revision is looked for by when it was made,
    /// what was written after it by a clock put back since is not taken for
    /// the copy's.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_clock_put_back_since_the_copy_does_not_move_its_last_revision() {
        let w = World::new("clock-back").await;
        w.thread("Kept").await;
        let restored = w.rev();
        let at = w.clock.advance(1_000);
        w.thread("Since").await;
        w.thread("Since, by a clock put back").await;
        let last = "UPDATE events SET at = ?1 WHERE seq = (SELECT MAX(seq) FROM events)";
        w.raw(&w.dir.join("record.db"), last, [at - 500]);
        let conn = Connection::open(w.dir.join("record.db")).unwrap();
        assert_eq!(rev_copied(&conn, at), Some(Revision(restored)));
        assert_eq!(rev_copied(&conn, 0), None);
        assert_eq!(rev_copied(&conn, 1), Some(Revision::ZERO), "from before anything was written");
    }

    /// Where the failed run's revisions cannot be read, ever, the record goes
    /// on far past any of them, once, and the hub goes on.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_record_goes_on_far_past_revisions_that_cannot_be_read() {
        type Harm = fn(&World, &Path);
        // Whether the failed run's own record is read all the same.
        let cases: [(&str, bool, Harm); 5] = [
            ("no last.json, and an older watchdog's marker", false, |w, _| {
                std::fs::remove_file(w.last()).unwrap();
                w.marker_names_no_folder();
            }),
            ("no folder", false, |_, aside| std::fs::remove_dir_all(aside).unwrap()),
            ("a damaged record", false, |_, aside| {
                let _ = std::fs::remove_file(aside.join("record.db-wal"));
                std::fs::write(aside.join("record.db"), [7u8; 8_192]).unwrap();
            }),
            ("a log kept apart from its record", true, |w, aside| {
                let apart = w.dir.join("backups/apart");
                std::fs::create_dir_all(&apart).unwrap();
                std::fs::write(apart.join("record.db-wal"), [7u8; 64]).unwrap();
                std::fs::write(w.last(), json!({ "result": "rolled_back", "rollback_id": "r1", "kept_folders": [aside, apart] }).to_string()).unwrap();
            }),
            ("one folder of two gone", true, |w, aside| {
                let gone = w.dir.join("backups/gone");
                std::fs::write(w.last(), json!({ "result": "rolled_back", "rollback_id": "r1", "kept_folders": [gone, aside] }).to_string()).unwrap();
            }),
        ];
        for (n, (what, read, harm)) in cases.into_iter().enumerate() {
            let mut w = World::new(&format!("unread-{n}")).await;
            let copy = w.copied();
            let restored = w.rev();
            w.thread("Lost").await;
            let lost = w.rev();
            let aside = w.rolled_back("r1", &copy);
            harm(&w, &aside);
            w.reconcile().await;
            let floor = if read { lost } else { restored } + UNREAD_REV_FLOOR_JUMP;
            assert_eq!((w.rev(), w.gaps().await), (floor, vec![(restored, floor)]), "{what}");
            assert!(w.put_right("r1").await, "{what}");
            w.thread("Kept").await;
            // Begun again, it moves no further.
            w.unmark();
            w.restart();
            w.reconcile().await;
            assert_eq!((w.rev(), w.gaps().await), (floor + 1, vec![(restored, floor)]), "{what}");
        }
    }

    /// While a kept record may yet be read, the revisions of the others are
    /// dead at once, and its own once it is read.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn revisions_read_later_are_dead_once_they_are_read() {
        let mut w = World::new("later-revs").await;
        let copy = w.copied();
        let restored = w.rev();
        w.thread("Lost").await;
        let lost = w.rev();
        let aside = w.rolled_back("r1", &copy);
        let second = w.dir.join("backups/second");
        std::fs::create_dir_all(&second).unwrap();
        Connection::open(aside.join("record.db")).unwrap().execute("VACUUM INTO ?1", [second.join("record.db").to_str().unwrap()]).unwrap();
        w.raw(&second.join("record.db"), "INSERT INTO events SELECT seq + 1, rev + 9, at, actor, cause, kind, row_kind, row_id, detail FROM events ORDER BY seq DESC LIMIT 1", []);
        std::fs::write(w.last(), json!({ "result": "rolled_back", "rollback_id": "r1", "kept_folders": [aside, second] }).to_string()).unwrap();
        let held = Connection::open(second.join("record.db")).unwrap();
        held.execute_batch("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE;").unwrap();
        w.reconcile().await;
        assert!(!w.put_right("r1").await);
        assert_eq!((w.rev(), w.gaps().await), (lost + 1, vec![(restored, lost + 1)]));

        drop(held);
        w.restart();
        w.reconcile().await;
        assert!(w.put_right("r1").await);
        assert_eq!((w.rev(), w.gaps().await), (lost + 10, vec![(restored, lost + 10)]));
    }

    /// A folder that is there and holds no record is one of a rollback cut
    /// short before it moved any: nothing is missing.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_kept_folder_with_no_record_in_it_is_not_missing_one() {
        let mut w = World::new("empty-folder").await;
        let copy = w.copied();
        let restored = w.rev();
        w.thread("Lost").await;
        let lost = w.rev();
        let aside = w.rolled_back("r1", &copy);
        let empty = w.dir.join("backups/empty");
        std::fs::create_dir_all(&empty).unwrap();
        std::fs::write(w.last(), json!({ "result": "rolled_back", "rollback_id": "r1", "kept_folders": [empty, aside] }).to_string()).unwrap();
        w.reconcile().await;
        assert!(w.put_right("r1").await);
        assert_eq!((w.rev(), w.gaps().await), (lost + 1, vec![(restored, lost + 1)]));
    }

    /// A kept record that cannot be looked at for now is not one that was
    /// never kept: it is read at the next start.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_kept_record_that_cannot_be_looked_at_is_not_missing() {
        let mut w = World::new("unseen").await;
        let copy = w.copied();
        let restored = w.rev();
        w.thread("Lost").await;
        let lost = w.rev();
        let aside = w.rolled_back("r1", &copy);
        let (kept, away) = (aside.join("record.db"), aside.join("away.db"));
        std::fs::rename(&kept, &away).unwrap();
        std::os::unix::fs::symlink(&kept, &kept).unwrap();
        w.reconcile().await;
        assert!(!w.put_right("r1").await);
        assert_eq!((w.rev(), w.gaps().await), (restored, Vec::new()));

        std::fs::remove_file(&kept).unwrap();
        std::fs::rename(&away, &kept).unwrap();
        w.restart();
        w.reconcile().await;
        assert!(w.put_right("r1").await);
        assert_eq!((w.rev(), w.gaps().await), (lost + 1, vec![(restored, lost + 1)]));
    }

    /// A kept record that still cannot be read a day on is waited for no
    /// more: the record goes far past what it may have given, once, however
    /// many starts there are. What it holds is put right all the same if it
    /// can be read later.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_kept_record_that_stays_unreadable_is_waited_for_a_day_at_most() {
        let mut w = World::new("unseen-for-long").await;
        let a = w.thread("A").await;
        let copy = w.copied();
        let restored = w.rev();
        let lost = w.post(&a, "lost").await;
        let aside = w.rolled_back("r1", &copy);
        let (kept, away) = (aside.join("record.db"), aside.join("away.db"));
        std::fs::rename(&kept, &away).unwrap();
        std::os::unix::fs::symlink(&kept, &kept).unwrap();
        for wait in [0, pill_proto::wire::HUB_RESTORE_RECENT_MS - 60_000] {
            w.clock.advance(wait);
            w.restart();
            w.reconcile().await;
            assert!(!w.put_right("r1").await);
            assert_eq!((w.rev(), w.gaps().await), (restored, Vec::new()), "{wait} ms on");
        }
        w.thread("Since").await;

        w.clock.advance(60_000);
        let floor = w.rev() + UNREAD_REV_FLOOR_JUMP;
        for start in 0..3 {
            w.restart();
            w.reconcile().await;
            assert!(!w.put_right("r1").await, "it may yet be read");
            assert_eq!((w.rev(), w.gaps().await), (floor, vec![(restored, floor)]), "start {start}");
        }
        assert_eq!(w.head().await, 0, "the premise: the boards' seqs are not known");

        std::fs::remove_file(&kept).unwrap();
        std::fs::rename(&away, &kept).unwrap();
        w.restart();
        w.reconcile().await;
        assert!(w.put_right("r1").await);
        assert_eq!((w.rev(), w.gaps().await), (floor, vec![(restored, floor)]));
        assert_eq!((w.head().await, w.told(&a).await), (lost, Vec::new()));
    }

    /// A kept record that stays unreadable for weeks: the events the copy's
    /// last revision was found by are compacted meanwhile, so it is found
    /// earlier. What is dead is widened down to it, and the record goes no
    /// further on.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_copys_last_revision_lost_to_compaction_moves_the_record_no_further() {
        let mut w = World::new("compacted-since").await;
        w.thread("Kept").await;
        let earlier = w.rev();
        w.thread("Kept too").await;
        let copy = w.copied();
        let restored = w.rev();
        assert!(earlier < restored);
        w.thread("Lost").await;
        let aside = w.rolled_back("r1", &copy);
        let kept = aside.join("record.db");
        std::fs::remove_file(&kept).unwrap();
        std::os::unix::fs::symlink(&kept, &kept).unwrap();
        w.clock.advance(pill_proto::wire::HUB_RESTORE_RECENT_MS);
        w.reconcile().await;
        let floor = restored + UNREAD_REV_FLOOR_JUMP;
        assert_eq!((w.rev(), w.gaps().await), (floor, vec![(restored, floor)]));
        w.thread("Since").await;
        let since = w.rev();
        assert!(since > floor);

        // Down to the event before, then to none from before the copy.
        for (gone_after, from) in [(earlier, earlier), (0, 0)] {
            let live = Connection::open(w.dir.join("record.db")).unwrap();
            assert!(live.execute("DELETE FROM events WHERE rev > ?1 AND rev <= ?2", [gone_after as i64, restored as i64]).unwrap() > 0);
            assert_eq!(rev_copied(&live, copy.1), Some(Revision(from)), "the premise: it is found earlier");
            drop(live);
            for start in 0..2 {
                w.restart();
                w.reconcile().await;
                assert!(!w.put_right("r1").await, "it may yet be read");
                assert_eq!((w.rev(), w.gaps().await), (since, vec![(from, floor)]), "from {from}, start {start}");
            }
        }
    }

    /// Nor do the dead revisions another kept record had noted wait for it
    /// any longer: the folder they are in may be deleted before it is read.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn dead_revisions_wait_a_day_at_most_for_a_record_that_stays_unreadable() {
        let mut w = World::new("forgotten-for-long").await;
        w.thread("Kept").await;
        let copy = w.copied();
        let at = w.rev();
        let aside = w.rolled_back("r2", &copy);
        w.raw(&aside.join("record.db"), "INSERT INTO rollback_rev_gaps (rollback_id, restored_rev, floor_rev, at) VALUES ('r1', 1, ?1, 7)", [at as i64]);
        let second = w.dir.join("backups/second");
        std::fs::create_dir_all(&second).unwrap();
        std::os::unix::fs::symlink(second.join("record.db"), second.join("record.db")).unwrap();
        std::fs::write(w.last(), json!({ "result": "rolled_back", "rollback_id": "r2", "kept_folders": [aside, second] }).to_string()).unwrap();
        w.reconcile().await;
        assert_eq!((w.rev(), w.gaps().await), (at, Vec::new()));

        w.clock.advance(pill_proto::wire::HUB_RESTORE_RECENT_MS);
        w.restart();
        w.reconcile().await;
        let floor = at + UNREAD_REV_FLOOR_JUMP;
        assert_eq!((w.rev(), w.gaps().await), (floor, vec![(1, at), (at, floor)]));
        assert!(!w.put_right("r2").await, "it may yet be read");
    }

    /// Two kept records, one with more than [`UNREAD_REV_FLOOR_JUMP`]
    /// revisions lost, and one that could be read later and then never: the
    /// record goes on as far past the first as past any it cannot read.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_record_found_unreadable_later_still_moves_it_far_past_the_others() {
        let mut w = World::new("unread-later").await;
        let copy = w.copied();
        let restored = w.rev();
        w.thread("Lost").await;
        let aside = w.rolled_back("r1", &copy);
        w.raw(&aside.join("record.db"), "INSERT INTO events SELECT seq + 1, rev + ?1, at, actor, cause, kind, row_kind, row_id, detail FROM events ORDER BY seq DESC LIMIT 1", [UNREAD_REV_FLOOR_JUMP as i64 + 50]);
        let highest = Connection::open(aside.join("record.db")).unwrap().query_row("SELECT MAX(rev) FROM events", [], |row| row.get::<_, i64>(0)).unwrap() as u64;
        let second = w.dir.join("backups/second");
        std::fs::create_dir_all(&second).unwrap();
        Connection::open(aside.join("record.db")).unwrap().execute("VACUUM INTO ?1", [second.join("record.db").to_str().unwrap()]).unwrap();
        std::fs::write(w.last(), json!({ "result": "rolled_back", "rollback_id": "r1", "kept_folders": [aside, second] }).to_string()).unwrap();
        let held = Connection::open(second.join("record.db")).unwrap();
        held.execute_batch("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE;").unwrap();
        w.reconcile().await;
        assert!(!w.put_right("r1").await);
        assert_eq!(w.gaps().await, [(restored, highest + 1)]);

        drop(held);
        std::fs::write(second.join("record.db"), [7u8; 8_192]).unwrap();
        w.restart();
        w.reconcile().await;
        assert!(w.put_right("r1").await);
        let floor = highest + 1 + UNREAD_REV_FLOOR_JUMP;
        assert_eq!((w.rev(), w.gaps().await), (floor, vec![(restored, floor)]));
    }

    /// What cannot be read is said once, and of the database it is wrong
    /// with: a kept one, or the record itself.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn what_cannot_be_read_is_said_once_and_by_its_own_name() {
        let mut w = World::new("said-once").await;
        let copy = w.copied();
        w.thread("Lost").await;
        let aside = w.rolled_back("r1", &copy);
        let restore = crate::transcripts::read_restores(&w.dir).pop().unwrap();
        let said = |live: &Path| {
            let undone = inspect_failed_records(&w.dir, live, &restore, &restore, Some(w.clock.now()));
            (undone.unread.into_iter().map(|unread| unread.why).collect::<Vec<_>>(), undone.revs_unread)
        };
        let (live, kept) = (w.dir.join("record.db"), aside.join("record.db"));
        assert_eq!(said(&live).0, Vec::<String>::new());

        // The record itself: the kept one of the same name is as good as ever.
        let harmed = w.dir.join("harmed/record.db");
        std::fs::create_dir_all(harmed.parent().unwrap()).unwrap();
        std::fs::write(&harmed, [7u8; 8_192]).unwrap();
        let (why, unread) = said(&harmed);
        assert!(why.len() == 1 && why[0].starts_with(&harmed.display().to_string()) && unread, "{why:?}");

        let _ = std::fs::remove_file(aside.join("record.db-wal"));
        std::fs::write(&kept, [7u8; 8_192]).unwrap();
        let (why, unread) = said(&live);
        assert!(why.len() == 1 && why[0].starts_with(&kept.display().to_string()) && unread, "{why:?}");
    }

    #[test]
    fn what_is_dead_is_worked_out_from_what_was_lost_and_noted() {
        let of = |common, highest| Some(LostRevs { common: Revision(common), highest: Revision(highest) });
        let gap = |restored, floor| Some((Revision(restored), Revision(floor)));
        let now = Revision(100);
        // The record as the copy left it, but where it is said.
        let dead_revs = |revs, unread, now, noted| dead_revs(revs, unread, now, now, noted, now, 1);
        assert_eq!(dead_revs(None, false, now, None), None);
        assert_eq!(dead_revs(of(100, 150), false, now, None), gap(100, 151));
        assert_eq!(dead_revs(of(100, 150), false, Revision(170), None), gap(100, 171), "given again since");
        assert_eq!(dead_revs(None, true, now, None), gap(100, 100 + UNREAD_REV_FLOOR_JUMP));
        assert_eq!(dead_revs(of(90, 150), true, now, None), gap(90, 150 + UNREAD_REV_FLOOR_JUMP));
        // What is noted says it all, or not.
        assert_eq!(dead_revs(of(100, 150), false, Revision(170), gap(100, 151)), None);
        assert_eq!(dead_revs(of(100, 150), false, Revision(170), gap(100, 150)), gap(100, 171));
        assert_eq!(dead_revs(of(100, 150), false, Revision(170), gap(101, 151)), gap(100, 151), "far enough, from too late");
        assert_eq!(dead_revs(None, true, now, gap(100, 100 + UNREAD_REV_FLOOR_JUMP)), None);
        assert_eq!(dead_revs(None, true, now, gap(90, 151)), gap(100, 100 + UNREAD_REV_FLOOR_JUMP));
        // As far past the last known to be lost, however many those are.
        let many = 100 + 2 * UNREAD_REV_FLOOR_JUMP;
        assert_eq!(dead_revs(of(100, many), true, Revision(many + 1), gap(100, many + 1)), gap(100, many + 1 + UNREAD_REV_FLOOR_JUMP));
        assert_eq!(dead_revs(of(100, many), true, Revision(many + 1), gap(100, many + UNREAD_REV_FLOOR_JUMP)), None);
        assert_eq!(dead_revs(None, true, Revision(u64::MAX), None), gap(u64::MAX, u64::MAX), "never past the last there is");
        // Written since the copy, or moved past what another rollback lost:
        // those after the copy's last are dead, as far as is not known.
        assert_eq!(super::dead_revs(None, true, Revision(60), now, None, now, 1), gap(60, 100 + UNREAD_REV_FLOOR_JUMP));
        assert_eq!(super::dead_revs(of(90, 150), false, Revision(60), now, None, now, 1), gap(90, 151), "what is known to be shared is");
        // Noted from later than the copy's last: those between are dead too,
        // and where it was noted far enough on, it goes no further.
        let far = 200 + UNREAD_REV_FLOOR_JUMP;
        assert_eq!(super::dead_revs(None, true, Revision(60), Revision(far + 9), gap(61, far), Revision(far + 9), 1), gap(60, far));
        assert_eq!(super::dead_revs(of(60, 150), true, now, Revision(far + 9), gap(61, far), Revision(far + 9), 1), gap(60, far));
        assert_eq!(super::dead_revs(None, true, Revision(60), now, gap(61, 60 + UNREAD_REV_FLOOR_JUMP), now, 1), gap(60, 100 + UNREAD_REV_FLOOR_JUMP), "not far enough");
        assert_eq!(super::dead_revs(None, true, Revision(60), now, gap(60, far), now, 1), None);
        // As far again for each rollback there is, from where the record
        // began and no further for those gone past already; and what a run
        // among fewer noted is not enough.
        let far = 100 + 3 * UNREAD_REV_FLOOR_JUMP;
        assert_eq!(super::dead_revs(None, true, now, now, None, now, 3), gap(100, far));
        assert_eq!(super::dead_revs(None, true, now, Revision(far), None, now, 3), gap(100, far + 1));
        assert_eq!(super::dead_revs(None, true, now, now, gap(100, far - 1), now, 3), gap(100, far));
        assert_eq!(super::dead_revs(None, true, now, Revision(far + 9), gap(100, far), Revision(far + 9), 3), None, "begun again");
        assert_eq!(super::dead_revs(of(100, far), true, now, now, None, now, 3), gap(100, far + UNREAD_REV_FLOOR_JUMP), "past what is known to be lost too");
        assert_eq!(super::dead_revs(of(100, 150), false, now, now, None, now, 3), gap(100, 151), "what is known is gone past alone");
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
        let past = reconcile(&w.record, &crate::transcripts::read_restores(&w.dir), &w.dir, &w.dir.join("record.db"), false).await;
        // Answered as where the record went on to, before anybody was told:
        // what the runner has yet to take in is after it.
        assert_eq!(w.gaps().await.last().map(|(_, floor)| *floor), Some(past.0));
        assert!(w.rev() > past.0, "at {}, past {past:?}", w.rev());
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
        let restore = crate::transcripts::read_restores(&w.dir).pop().unwrap();
        for wanted in [true, false] {
            let undone = inspect_failed_records(&w.dir, &w.dir.join("record.db"), &restore, &restore, wanted.then(|| w.clock.now()));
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
        let cases: [(&str, bool, Harm); 10] = [
            ("a message of no board", true, |w, aside| w.raw(&aside.join("record.db"), "INSERT INTO r_board_post (id, rev, created_rev, gone, body) VALUES ('bpo_none', 1, 1, 0, '{}')", [])),
            ("no last.json", true, |w, _| std::fs::remove_file(w.last()).unwrap()),
            ("another update's last.json", true, |w, _| std::fs::write(w.last(), json!({ "result": "done", "to": "0.3.0" }).to_string()).unwrap()),
            ("a last.json that names no folder", true, |w, _| std::fs::write(w.last(), json!({ "result": "rolled_back", "rollback_id": "r1", "kept_folders": [] }).to_string()).unwrap()),
            ("no last.json, and an older watchdog's marker", false, |w, _| {
                std::fs::remove_file(w.last()).unwrap();
                w.marker_names_no_folder();
            }),
            ("another rollback's last.json, and an older watchdog's marker", false, |w, aside| {
                w.marker_names_no_folder();
                std::fs::write(w.last(), json!({ "result": "rolled_back", "rollback_id": "r0", "kept_folders": [aside] }).to_string()).unwrap()
            }),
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

    /// A thread its queued message moves to a new target, as room somebody
    /// made starts its turn, was handed off by nobody: what made
    /// the room alone is told, whether the turn waited in the queue itself
    /// or behind the resource its thread waited for. A handoff asked for is.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_thread_its_message_moves_as_room_is_made_is_not_told_and_a_handoff_is() {
        let mut w = World::new("handed").await;
        w.ok(w.me.clone(), "harness.add", json!({ "name": "a-harness", "version": "1" })).await;
        // A model is off until an account serves it.
        w.ok(w.me.clone(), "account.add", json!({ "name": "An account", "kind": "key", "format": "messages", "address": "https://models.example", "credential": "a-key" })).await;
        w.ok(w.me.clone(), "model.add", json!({ "name": "a-model", "names": { "harnesses": [{ "harness": "a-harness", "name": "a-model" }] }, "efforts": ["low", "high"], "accounts": ["An account"] })).await;
        let mut places = Vec::new();
        for (name, at_once) in [("Full", 1), ("Free", 4)] {
            places.push(made(w.ok(w.me.clone(), "place.add", json!({ "name": name, "where": "here", "at_once": at_once, "when_full": { "then": "queue" } })).await));
        }
        let [full, free] = places.as_slice() else { panic!("{places:?}") };
        let mut threads = Vec::new();
        for (title, place) in [("Runs", full), ("Queued", full), ("Waits", free), ("Moves", free), ("Gives", free), ("Hands", free)] {
            let args = json!({ "project": w.project, "title": title, "model": "a-model", "harness": "a-harness", "effort": "high", "place": place });
            threads.push(made(w.ok(w.me.clone(), "thread.create", args).await));
        }
        let [runs, queued, waits, moves, gives, hands] = threads.as_slice() else { panic!("{threads:?}") };
        let printer = made(w.ok(w.me.clone(), "resource.add", json!({ "name": "Printer", "at_once": 1 })).await);
        for (thread, started) in [(gives, true), (waits, false)] {
            let took = w.ok(agent(thread), "resource.take", json!({ "resource": printer })).await.output;
            assert_eq!(matches!(took, Output::Started), started, "the premise: {took:?}");
        }
        for (thread, target) in [(runs, Value::Null), (queued, json!({ "effort": "low" })), (waits, json!({ "effort": "low" }))] {
            w.ok(w.me.clone(), "thread.send", json!({ "thread": thread, "text": "Go on.", "execution_target": target })).await;
        }
        for (thread, started) in [(runs, true), (queued, false)] {
            let wanted = w.ok(Actor::Hub, "hub.turn_wanted", json!({ "thread": thread })).await.output;
            assert_eq!(matches!(wanted, Output::Started), started, "the premise: {wanted:?}");
        }
        let copy = w.copied();
        let before = [w.told(queued).await, w.told(waits).await];

        for (by, name, args, moved) in [
            (moves, "queue.move", json!({ "who": { "kind": "thread", "thread": queued }, "to": { "kind": "place", "place": free } }), queued),
            (gives, "resource.give_back", json!({ "resource": printer }), waits),
            (hands, "thread.handoff", json!({ "thread": hands, "effort": "low" }), hands),
        ] {
            let applied = w.ok(agent(by), name, args).await;
            assert!(applied.events.iter().any(|event| event.kind == pill_proto::EventKind::ThreadHandedOff && event.actor == agent(by) && event.row.id == *moved), "the premise: {applied:?}");
        }
        w.rolled_back("r1", &copy);
        w.reconcile().await;

        assert!(w.put_right("r1").await);
        assert_eq!([w.told(queued).await, w.told(waits).await], before);
        for (thread, line) in [
            (moves, format!("- queued threads or jobs moved to wait for something else: `{queued}`")),
            (gives, format!("- resource.given_back: `{printer}`")),
            (hands, format!("- thread.handed_off: `{hands}`")),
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
        let mut restore = crate::transcripts::read_restores(&w.dir).pop().unwrap();
        let now = w.clock.now();
        let swept_jobs = |dir: &Path, restore: &HubRestored, last: &HubRestored| swept_jobs(dir, restore, last, now);
        assert_eq!(swept_jobs(&w.dir, &restore, &restore), HashSet::from([(job(1), a.clone()), (job(4), b.clone()), (job(5), a.clone())]));
        // Nor does it look at all where the last is over a day ago by a clock
        // put back since the one before it.
        let long_ago = HubRestored { at: now - pill_proto::wire::HUB_RESTORE_RECENT_MS, ..restore.clone() };
        assert!(swept_jobs(&w.dir, &restore, &long_ago).is_empty());
        restore.copy_at = 0;
        assert_eq!(swept_jobs(&w.dir, &restore, &restore), HashSet::from([(job(5), a.clone())]));
        // Of a restore before the last, as the sweep for the last tells of it:
        // by the journal only where both copies' times are known, and not at
        // all where its own alone is not.
        let at = |copy_at| HubRestored { copy_at, ..restore.clone() };
        assert_eq!([(1, 1), (1, 0), (0, 0), (0, 1)].map(|(own, last)| swept_jobs(&w.dir, &at(own), &at(last)).len()), [3, 1, 1, 0]);
        // Cut short: what reads of it is what the sweep goes by.
        let journal = w.dir.join("sandbox-job-journal.json");
        let whole = std::fs::read(&journal).unwrap();
        std::fs::write(&journal, &whole[..whole.len() - 3]).unwrap();
        assert_eq!(swept_jobs(&w.dir, &at(1), &at(1)), HashSet::from([(job(1), a.clone()), (job(5), a.clone())]));
        assert_eq!(std::fs::read(&journal).unwrap(), whole[..whole.len() - 3], "only looked at");
        // Nothing of it reads: every job is told of, never none.
        std::fs::write(w.dir.join("sandbox-job-journal.json"), "{").unwrap();
        std::fs::remove_file(w.dir.join("sandbox-active-jobs.json")).unwrap();
        assert!(swept_jobs(&w.dir, &restore, &restore).is_empty());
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

    /// Two updates failed one after the other, with no hub that puts
    /// anything right between them: the boards go on past what either gave,
    /// and each thread is told of each rollback that undid something of its.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn what_each_of_two_rollbacks_in_a_row_undid_is_put_right() {
        let mut w = World::new("in-a-row").await;
        let (a, b) = (w.thread("A").await, w.thread("B").await);
        let copy = w.copied();
        let first = [w.post(&a, "lost 1").await, w.post(&a, "lost 2").await, w.post(&a, "lost 3").await];
        w.rolled_back("r1", &copy);
        let copy = w.copied();
        // The second failed run gave the first two seqs again, and no more.
        assert_eq!([w.post(&b, "lost 4").await, w.post(&a, "lost 5").await], first[..2]);
        w.rolled_back("r2", &copy);
        w.reconcile().await;

        assert!(w.put_right("r1").await && w.put_right("r2").await);
        let (told_a, told_b) = (w.told(&a).await, w.told(&b).await);
        let ([of_r1, of_r2], [b_of_r2]) = (told_a.as_slice(), told_b.as_slice()) else { panic!("{told_a:?} {told_b:?}") };
        for (text, id, seqs) in [(of_r1, "r1", &first[..]), (of_r2, "r2", &first[1..2]), (b_of_r2, "r2", &first[..1])] {
            let list = seqs.iter().map(|seq| format!("#{seq} in `waves/active`")).collect::<Vec<_>>().join(", ");
            assert!(text.contains(&format!("rollback `{id}`")) && text.contains(&format!("\n- board messages posted: {list}\n")), "{id}: {text}");
            assert!(text.contains("a reply to it is refused"), "{id}: {text}");
        }
        // Not again at the next start.
        w.restart();
        w.reconcile().await;
        assert_eq!((w.told(&a).await, w.told(&b).await), (told_a, told_b));
        assert_eq!(w.post(&b, "goes on").await, first[2] + 1);
    }

    /// An earlier rollback is put right again only where that went with a
    /// later one: its floors, its notices and its note are in the copy put
    /// back, or none of them is.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_earlier_rollback_is_put_right_again_only_where_a_later_one_undid_that() {
        for kept in [true, false] {
            let mut w = World::new(&format!("again-{kept}")).await;
            let a = w.thread("A").await;
            let copy = w.copied();
            let lost = w.post(&a, "lost").await;
            w.rolled_back("r1", &copy);
            let early = w.copied();
            w.reconcile().await;
            let told = w.told(&a).await;
            assert_eq!(told.len(), 1, "{told:?}");
            let copy = if kept { w.copied() } else { early };
            w.rolled_back("r2", &copy);
            assert_eq!((w.put_right("r1").await, w.told(&a).await.len()), (kept, kept as usize), "the premise");
            w.reconcile().await;
            assert_eq!(w.told(&a).await, told, "kept: {kept}");
            assert!(w.put_right("r1").await && w.put_right("r2").await);
            assert_eq!(w.post(&a, "goes on").await, lost + 1);
        }
    }

    /// An earlier rollback whose databases cannot be read holds up none
    /// after it: tried again where that may pass, given up where they are
    /// gone.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_earlier_rollback_that_cannot_be_read_holds_up_no_later_one() {
        for gone in [true, false] {
            let mut w = World::new(&format!("unread-{gone}")).await;
            let (a, b) = (w.thread("A").await, w.thread("B").await);
            let copy = w.copied();
            w.post(&a, "lost").await;
            let first = w.rolled_back("r1", &copy);
            let copy = w.copied();
            w.post(&b, "lost").await;
            w.rolled_back("r2", &copy);
            let held = if gone {
                std::fs::remove_dir_all(&first).unwrap();
                None
            } else {
                // Held by another for now: whole in one file, which a lock
                // keeps from every reader.
                let whole = first.join("whole.db");
                Connection::open(first.join("record.db")).unwrap().execute("VACUUM INTO ?1", [whole.to_str().unwrap()]).unwrap();
                for log in ["record.db-wal", "record.db-shm"] {
                    let _ = std::fs::remove_file(first.join(log));
                }
                std::fs::rename(&whole, first.join("record.db")).unwrap();
                let held = Connection::open(first.join("record.db")).unwrap();
                held.execute_batch("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE;").unwrap();
                Some(held)
            };
            w.reconcile().await;
            assert_eq!((w.put_right("r1").await, w.put_right("r2").await), (gone, true));
            assert_eq!((w.told(&a).await.len(), w.told(&b).await.len()), (0, 1), "gone: {gone}");

            drop(held);
            w.restart();
            w.reconcile().await;
            assert!(w.put_right("r1").await);
            assert_eq!((w.told(&a).await.len(), w.told(&b).await.len()), (!gone as usize, 1), "gone: {gone}");
        }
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
            assert!(!w.put_right("r1").await && w.head().await == 0 && w.told(&a).await.is_empty() && w.gaps().await.is_empty());
            w.restart();
        }
    }

    /// The hub's own start puts a rollback right; a shadow one on the same
    /// folder does not, nor one refused for a move that is not under way.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_hub_puts_a_rollback_right_as_it_starts() {
        let mut w = World::new("start").await;
        let a = w.thread("A").await;
        // Two updates failed one after the other, and no hub of this build
        // started between them. The first gave the later seq.
        let copy = w.copied();
        w.post(&a, "lost").await;
        let lost = w.post(&a, "lost too").await;
        w.rolled_back("r0", &copy);
        let copy = w.copied();
        assert_eq!(w.post(&a, "lost again").await, lost - 1);
        w.rolled_back("r1", &copy);
        // The hub's start opens the record itself.
        w.stop();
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
            let project = w.project.parse::<ProjectId>().unwrap();
            let found = hub.record.read(move |store| Ok((store.board_head(&project)?, store.rollback_reconciled("r0")?, store.rollback_reconciled("r1")?))).await.unwrap();
            let gaps = hub.record.rollback_rev_gaps().await.unwrap();
            assert_eq!(gaps.len(), if shadow { 0 } else { 2 }, "shadow: {shadow}");
            // The runner lags behind none of the revisions gone past.
            let seen = hub.runner_health().snapshot().seen_rev;
            assert!(gaps.iter().all(|(_, floor)| seen >= floor.0), "seen {seen}: {gaps:?}");
            hub.stop().await;
            assert_eq!(found, if shadow { (0, false, false) } else { (lost, true, true) }, "shadow: {shadow}");
            for id in ["r0", "r1"] {
                let wake = format!("rollback:{id}:wake:{a}");
                let told = Connection::open(w.dir.join("record.db")).unwrap().query_row("SELECT COUNT(*) FROM events WHERE kind = 'thread.message_queued' AND cause = ?1", [wake], |row| row.get::<_, i64>(0)).unwrap();
                assert_eq!(told, i64::from(!shadow), "shadow: {shadow}, {id}");
            }
        }
    }

    /// A stopped hub's databases are closed, not closing: one still open as
    /// they are copied deletes its `-wal` and `-shm` under the copy.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_world_stopped_holds_none_of_its_databases_open() {
        let mut w = World::new("closed").await;
        // As `/proc` names what is in it, wherever the temporary folder's
        // own path goes through a link.
        let dir = w.dir.canonicalize().unwrap();
        let open = |dir: &Path| -> Vec<PathBuf> {
            let held = std::fs::read_dir("/proc/self/fd").unwrap().flatten().filter_map(|fd| std::fs::read_link(fd.path()).ok());
            held.filter(|file| file.starts_with(dir)).collect()
        };
        assert!(!open(&dir).is_empty(), "the premise: the record is open");
        w.stop();
        assert_eq!(open(&dir), Vec::<PathBuf>::new());
        w.restart();
        assert!(!open(&dir).is_empty());
    }

    /// A rollback whose copy back of the record failed: the hub that starts
    /// after it finds no workspace, and says why and where its copy is.
    #[tokio::test]
    async fn a_hub_whose_record_was_not_put_back_says_so_as_it_refuses_to_start() {
        let mut w = World::new("left").await;
        w.stop();
        let (copy, copy_at) = w.copied();
        let aside = pill_watchdog::failed_folder(&w.dir, "0.2.0", copy_at + 1);
        let pending: pill_watchdog::Pending = serde_json::from_value(json!({ "from": "0.1.0", "to": "0.2.0", "swapped": [], "snapshot": copy, "at": copy_at })).unwrap();
        let marked = pill_watchdog::rollback_marker(&pending, "/healthz said nothing", &aside, || "r0".into());
        std::fs::create_dir_all(&aside).unwrap();
        std::fs::rename(w.dir.join("record.db"), aside.join("record.db")).unwrap();
        let last = pill_watchdog::rollback_last(&marked, "/healthz said nothing", &["the databases: No space left on device (os error 28)".into()], copy_at + 2);
        std::fs::create_dir_all(w.dir.join("upgrade")).unwrap();
        std::fs::write(w.last(), last.to_string()).unwrap();

        let left = say_left(&w.dir).unwrap();
        let said = left_words(&left, "0.2.0", &w.dir);
        assert!(said.starts_with("the rollback of the update to 0.2.0 did not put every database back: the databases: No space left"), "{said}");
        assert!(said.contains(&format!("are in {}: copy them somewhere safe", copy.display())) && !said.contains("not there any more"), "{said}");
        assert_eq!(left_warning(&w.dir), Some(said));
        let Err(why) = crate::Hub::start(crate::Config::at(&w.dir), w.clock.clone()).await else { panic!("it started") };
        assert!(why.contains("no workspace has been made here yet, or it was lost to a failed update: not every database was put back"), "{why}");
        let name = copy.file_name().unwrap().to_str().unwrap();
        assert!(why.ends_with(&format!("backups/{name}")), "{why}");

        // Named on by a later update that was not made, and gone by hand.
        std::fs::remove_dir_all(&copy).unwrap();
        std::fs::write(w.last(), json!({ "result": "refused", "to": "0.3.0", "problems": [], "snapshots": [copy] }).to_string()).unwrap();
        let said = left_words(&say_left(&w.dir).unwrap(), "0.3.0", &w.dir);
        assert!(said.starts_with("an earlier rollback did not finish cleanly. ") && !said.contains("0.3.0"), "{said}");
        assert!(said.ends_with(&format!("not there any more: {}", copy.display())) && !said.contains("copy them"), "nothing is there to copy: {said}");
        // Nothing left where an update went through, none was made, or the
        // file cannot be read (said in the log).
        for clean in [json!({ "result": "done", "to": "0.3.0" }).to_string(), "{".into()] {
            std::fs::write(w.last(), clean).unwrap();
            assert_eq!(say_left(&w.dir), None);
        }
        assert!(left_warning(&w.dir).unwrap().contains("is not known: "), "one that cannot be read is said");
        std::fs::remove_file(w.last()).unwrap();
        assert_eq!((say_left(&w.dir), left_warning(&w.dir)), (None, None));
    }

    /// The log says a database was not put back only where one was not, and
    /// to copy only the snapshots that are there.
    #[test]
    fn what_a_rollback_left_is_said_as_it_is() {
        let dir = std::env::temp_dir().join(format!("pill-hub-rollback-words-{}", std::process::id()));
        let (kept, gone) = (dir.join("backups/pre-0.2.0"), dir.join("backups/pre-0.1.0"));
        std::fs::create_dir_all(&kept).unwrap();
        let words = |problem: &str, snapshots: &[&PathBuf]| {
            let left = pill_watchdog::RollbackLeft { problems: vec![problem.into()], snapshots: snapshots.iter().map(|dir| dir.to_path_buf()).collect() };
            left_words(&left, "0.2.0", &dir)
        };
        for beside in ["the rollback's marker (pending.json): denied", "the binaries: denied"] {
            assert_eq!(words(beside, &[]), format!("the rollback of the update to 0.2.0 did not finish cleanly: {beside}"));
        }
        assert_eq!(words("the databases: denied", &[]), "the rollback of the update to 0.2.0 did not put every database back: the databases: denied");
        let said = words("the databases: denied", &[&gone, &kept]);
        assert!(said.contains(&format!("are in {}: copy them", kept.display())), "{said}");
        assert!(said.ends_with(&format!("not there any more: {}", gone.display())), "{said}");
        // Named where it was before the hub's folder was moved: said where it is.
        let said = words("the databases: denied", &[&PathBuf::from("/nowhere/backups/pre-0.2.0")]);
        assert!(said.contains(&format!("are in {}: copy them", kept.display())) && !said.contains("/nowhere"), "{said}");
        std::fs::remove_dir_all(&dir).unwrap();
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
        // A thread its queued message moved as room was made for its turn,
        // beside what made the room, however near its point that is.
        let moved = || json!({ "by": { "kind": "hub" }, "message": "01JD0000000000000000000009" });
        assert_eq!(lines(&[("wake.cancelled", "wak_1", none()), ("thread.handed_off", "thr_2", moved())]), ["wake.cancelled: `wak_1`"]);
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
        assert!(told("thread.handed_off", &json!({ "by": { "kind": "hub" } })) && !told("thread.handed_off", &json!({ "by": { "kind": "hub" }, "message": "01JD0000000000000000000009" })));
        assert!(told("queue.entered", &json!({ "waits_for": { "kind": "resource", "resource": "res_1" } })) && !told("queue.entered", &json!({ "waits_for": { "kind": "role", "role": "rol_1" } })));
    }
}
