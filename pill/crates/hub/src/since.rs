//! "Since you looked": a few plain lines on a project, from what the record
//! says happened in it after the member's seen mark: which tasks closed,
//! which got stuck and why, which started, which are new, which outcomes
//! closed.
//!
//! The member's seen mark is the newest of the marks the member keeps: an
//! older device's mark on the project, the Inbox mark (`needs_you`) and an
//! older device's What changed mark (no screen writes either of those two
//! older marks any more). The Inbox moves its mark up to just before the
//! oldest ask still unread in any place, so a look at Home alone leaves it
//! behind a project's unread asks. The lines are kept until something in
//! the project changes: asked again with nothing new, the record's events
//! since the last answer are read and found to be about other projects,
//! and the same lines come back.
//!
//! Only the kinds of event a line is made from are read, and of those the
//! newest [`SINCE_EVENT_LIMIT`]: a member with no mark, or one long away, is
//! told of the latest, and the hub never reads the whole history for it. When
//! none of the latest is the project's, older ones left out may be: it is
//! never said then that nothing moved.

use std::collections::HashMap;
use std::sync::Mutex;

use pill_proto::{Event, EventKind, Item, MemberId, Outcome, ProjectId, Revision, RowKind, RowRef, Seen, SeenList};
use pill_record::{RecordStore, SqliteStore, StoreError};

use crate::record::Record;

/// The most lines given.
const LINES: usize = 3;
/// The most names a line lists.
const NAMES: usize = 3;
/// The line when nothing of the project's moved.
const NOTHING: &str = "Nothing moved since you last looked.";
/// The line when nothing did in what was read, and there was more.
const NOTHING_LATELY: &str = "Nothing moved in the latest activity; older activity was skipped.";
/// The most events the lines are made from: the newest since the mark.
const SINCE_EVENT_LIMIT: usize = 5_000;
/// The events a line is made from.
const COUNTED_KINDS: [EventKind; 7] = [
    EventKind::ItemFiled,
    EventKind::ItemClosed,
    EventKind::ItemStuck,
    EventKind::ItemClaimed,
    EventKind::ItemReopened,
    EventKind::OutcomeClosed,
    EventKind::OutcomeOffered,
];

#[derive(Clone)]
struct Kept {
    seen: Revision,
    /// The record's revision the lines were made at.
    at: Revision,
    lines: Vec<String>,
}

#[derive(Default)]
pub struct SinceSeen {
    kept: Mutex<HashMap<(MemberId, ProjectId), Kept>>,
}

impl SinceSeen {
    /// The lines for a member on a project, and the revision he had seen.
    pub async fn lines(&self, record: &Record, member: &MemberId, project: &ProjectId) -> Result<(Revision, Vec<String>), String> {
        self.lines_of_newest(record, member, project, SINCE_EVENT_LIMIT).await
    }

    /// [`SinceSeen::lines`], made from the newest `limit` events.
    async fn lines_of_newest(&self, record: &Record, member: &MemberId, project: &ProjectId, limit: usize) -> Result<(Revision, Vec<String>), String> {
        let key = (member.clone(), project.clone());
        let before = self.kept.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(&key).cloned();
        let (who, of) = (member.clone(), project.clone());
        let made = record
            .read(move |store| {
                let seen = seen_mark(store, &who, &of)?;
                let now = store.revision();
                if let Some(kept) = before.filter(|kept| kept.seen == seen) {
                    if kept.at == now {
                        return Ok(kept);
                    }
                    // With some left out, one of them may be the project's:
                    // the lines are made again.
                    let (newer, left_out) = store.events_since_kinds_recent(kept.at, &COUNTED_KINDS, limit)?;
                    if !left_out && !about(store, &of, &newer)? {
                        return Ok(Kept { at: now, ..kept });
                    }
                }
                let (events, left_out) = store.events_since_kinds_recent(seen, &COUNTED_KINDS, limit)?;
                Ok(Kept { seen, at: now, lines: say(store, &of, &events, left_out)? })
            })
            .await
            .map_err(|err| err.to_string())?;
        let answer = (made.seen, made.lines.clone());
        self.kept.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(key, made);
        Ok(answer)
    }
}

/// The revision the member had seen the project at: the newest of the
/// Inbox mark and two older marks no screen writes any more (one on the
/// project, What changed's), else none. Taking the newest, an older mark
/// held still never keeps the answer behind the Inbox's, and the Inbox's
/// keeps it from being counted from the record's start.
fn seen_mark(store: &SqliteStore, member: &MemberId, project: &ProjectId) -> Result<Revision, StoreError> {
    let on_project = pill_proto::seen_key(member, &RowRef::new(RowKind::Project, project.to_string()));
    let lists = [SeenList::NeedsYou, SeenList::WhatChanged].map(|list| pill_proto::seen_key(member, &list.row()));
    let mut mark = Revision::ZERO;
    for key in std::iter::once(&on_project).chain(&lists) {
        if let Some(seen) = store.find::<Seen>(key)? {
            mark = mark.max(seen.seen_rev);
        }
    }
    Ok(mark)
}

/// Whether any of these events (of [`COUNTED_KINDS`]) is about the project's
/// tasks or outcomes.
fn about(store: &SqliteStore, project: &ProjectId, events: &[Event]) -> Result<bool, StoreError> {
    for event in events {
        if in_project(store, project, &event.row)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn in_project(store: &SqliteStore, project: &ProjectId, row: &RowRef) -> Result<bool, StoreError> {
    Ok(match row.kind {
        RowKind::Item => store.find::<Item>(&row.id)?.is_some_and(|item| item.project.as_ref() == Some(project)),
        RowKind::Outcome => store.find::<Outcome>(&row.id)?.is_some_and(|outcome| &outcome.project == project),
        _ => false,
    })
}

/// The lines, from the events after the mark (of [`COUNTED_KINDS`]): each
/// task and outcome named once, by what last became of it. `left_out`:
/// older ones were not read, so none of the project's among these is no
/// proof that nothing moved.
fn say(store: &SqliteStore, project: &ProjectId, events: &[Event], left_out: bool) -> Result<Vec<String>, StoreError> {
    let mut last: HashMap<String, (EventKind, RowRef)> = HashMap::new();
    let mut order = Vec::new();
    for event in events {
        let key = format!("{}:{}", event.row.kind.as_str(), event.row.id);
        if !last.contains_key(&key) {
            order.push(key.clone());
        }
        last.insert(key, (event.kind, event.row.clone()));
    }
    let (mut closed, mut started, mut added, mut outcomes) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut stuck: Vec<(String, String)> = Vec::new();
    for key in order {
        let (kind, row) = &last[&key];
        match row.kind {
            RowKind::Item => {
                let Some(item) = store.find::<Item>(&row.id)? else { continue };
                if item.project.as_ref() != Some(project) {
                    continue;
                }
                match kind {
                    EventKind::ItemClosed => closed.push(item.title.clone()),
                    EventKind::ItemStuck => stuck.push((item.title.clone(), item.stuck.as_ref().map(|said| said.reason.clone()).unwrap_or_default())),
                    EventKind::ItemClaimed | EventKind::ItemReopened => started.push(item.title.clone()),
                    // Filed and taken at once is started; filed alone is new.
                    EventKind::ItemFiled if item.claim.is_some() => started.push(item.title.clone()),
                    EventKind::ItemFiled => added.push(item.title.clone()),
                    _ => {}
                }
            }
            RowKind::Outcome => {
                let Some(outcome) = store.find::<Outcome>(&row.id)? else { continue };
                if &outcome.project == project {
                    outcomes.push((outcome.title.clone(), *kind));
                }
            }
            _ => {}
        }
    }
    let mut lines = Vec::new();
    if !closed.is_empty() {
        lines.push(format!("{} closed: {}.", count(closed.len(), "task", "tasks"), names(&closed)));
    }
    match stuck.as_slice() {
        [] => {}
        [(title, reason)] if !reason.is_empty() => lines.push(format!("{title} is stuck: {}.", reason.trim_end_matches('.'))),
        [(title, _)] => lines.push(format!("{title} is stuck.")),
        many => lines.push(format!("{} got stuck: {}.", count(many.len(), "task", "tasks"), names(&many.iter().map(|(title, _)| title.clone()).collect::<Vec<_>>()))),
    }
    let done: Vec<String> = outcomes.iter().filter(|(_, kind)| *kind == EventKind::OutcomeClosed).map(|(title, _)| title.clone()).collect();
    let offered: Vec<String> = outcomes.iter().filter(|(_, kind)| *kind == EventKind::OutcomeOffered).map(|(title, _)| title.clone()).collect();
    if !done.is_empty() {
        lines.push(format!("Done: {}.", names(&done)));
    }
    if !offered.is_empty() {
        lines.push(format!("Ready to close: {}.", names(&offered)));
    }
    if !started.is_empty() {
        lines.push(format!("{} started: {}.", count(started.len(), "task", "tasks"), names(&started)));
    }
    if !added.is_empty() {
        lines.push(format!("{} new: {}.", count(added.len(), "task", "tasks"), names(&added)));
    }
    if lines.is_empty() {
        lines.push(if left_out { NOTHING_LATELY } else { NOTHING }.into());
    }
    lines.truncate(LINES);
    Ok(lines)
}

fn count(n: usize, one: &str, many: &str) -> String {
    const WORDS: [&str; 10] = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
    let number = WORDS.get(n).map_or_else(|| n.to_string(), |word| (*word).to_owned());
    format!("{number} {}", if n == 1 { one } else { many })
}

/// `a`, `a and b`, `a, b and c`, `a, b, c and 2 more`.
fn names(all: &[String]) -> String {
    let shown: Vec<&str> = all.iter().take(NAMES).map(String::as_str).collect();
    let more = all.len().saturating_sub(NAMES);
    match (shown.as_slice(), more) {
        ([one], 0) => (*one).to_owned(),
        (list, 0) => format!("{} and {}", list[..list.len() - 1].join(", "), list[list.len() - 1]),
        (list, more) => format!("{} and {more} more", list.join(", ")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_read_as_a_sentence() {
        let list = |n: usize| (1..=n).map(|i| format!("t{i}")).collect::<Vec<_>>();
        assert_eq!(names(&list(1)), "t1");
        assert_eq!(names(&list(2)), "t1 and t2");
        assert_eq!(names(&list(3)), "t1, t2 and t3");
        assert_eq!(names(&list(5)), "t1, t2, t3 and 2 more");
        assert_eq!(count(2, "task", "tasks"), "Two tasks");
        assert_eq!(count(12, "task", "tasks"), "12 tasks");
    }

    use serde_json::{json, Value};

    /// A record in a folder of its own, its owner, and what it was made
    /// with before the hub opened it.
    async fn kept(name: &str, before: impl FnOnce(&rusqlite::Connection)) -> (Record, MemberId, crate::transcripts::Transcripts, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("pill-hub-since-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let clock = std::sync::Arc::new(crate::clock::ManualClock::at(1_800_000_000_000));
        let path = dir.join("record.db");
        let owner = crate::record::init(&path, "A workspace", "Its owner", clock.as_ref()).unwrap();
        before(&rusqlite::Connection::open(&path).unwrap());
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let grouping = crate::transcripts::Grouping { every: std::time::Duration::from_millis(5), most: 1_000, backlog: 10_000 };
        let transcripts = crate::transcripts::Transcripts::open(&dir.join("transcripts.db"), grouping, crate::outbox::Outbox::with_bound(64), tx.clone()).unwrap();
        let record = Record::open(&path, transcripts.said().unwrap(), clock, tx, false, pill_proto::DEFAULT_REGISTRY_NUDGE_MS, pill_record::DEFAULT_BOARD_SWEEP_MS).unwrap();
        (record, owner, transcripts, dir)
    }

    /// The member's command, done: what it gave.
    async fn done(record: &Record, owner: &MemberId, name: &str, args: Value) -> Value {
        static SENT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let id = format!("c{}", SENT.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        let command = crate::tool_args::command(name, args).unwrap();
        let applied = record.apply(pill_proto::Envelope::new(id, pill_proto::Actor::Member { member: owner.clone() }, command)).await;
        serde_json::to_value(applied.unwrap_or_else(|refused| panic!("`{name}`: {refused}")).output).unwrap()
    }

    async fn project(record: &Record, owner: &MemberId, name: &str) -> ProjectId {
        ProjectId::parse(done(record, owner, "project.create", json!({ "name": name })).await["row"]["id"].as_str().unwrap()).unwrap()
    }

    async fn file(record: &Record, owner: &MemberId, project: &ProjectId, title: &str) -> String {
        let filed = done(record, owner, "item.file", json!({ "project": project, "title": title })).await;
        filed["item"].as_str().unwrap_or_else(|| panic!("{filed}")).to_owned()
    }

    /// A member with no mark, on a long history nearly all of it others':
    /// the lines are right, made from no more than the newest events of the
    /// kinds that make one.
    #[tokio::test]
    async fn a_member_with_no_mark_is_told_from_a_bounded_read() {
        const COUNTED: usize = SINCE_EVENT_LIMIT + 1_000;
        let (record, owner, _transcripts, dir) = kept("no-mark", |raw| {
            raw.execute_batch(&format!(
                "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
                 INSERT INTO events (seq, rev, at, actor, cause, kind, row_kind, row_id, detail) \
                 SELECT at.seq + i, at.rev + i, 1, '{{\"kind\":\"hub\"}}', NULL, CASE WHEN i % 4 = 0 THEN 'item.filed' ELSE 'item.renewed' END, 'item', 'itm_gone', '{{}}' \
                 FROM n, (SELECT MAX(seq) AS seq, MAX(rev) AS rev FROM events) AS at",
                COUNTED * 4
            ))
            .unwrap();
        })
        .await;
        let ours = project(&record, &owner, "Ours").await;
        let other = project(&record, &owner, "Another").await;
        let banner = file(&record, &owner, &ours, "Banner").await;
        file(&record, &owner, &ours, "Poster").await;
        file(&record, &owner, &other, "Not ours").await;
        done(&record, &owner, "item.close", json!({ "item": banner, "proof": { "kind": "manual", "note": "done" } })).await;

        let (read, left_out) = record.read(|store| store.events_since_kinds_recent(Revision::ZERO, &COUNTED_KINDS, SINCE_EVENT_LIMIT)).await.unwrap();
        assert_eq!((read.len(), left_out), (SINCE_EVENT_LIMIT, true));
        let since = SinceSeen::default();
        let want = (Revision::ZERO, vec!["One task closed: Banner.".to_owned(), "One task new: Poster.".to_owned()]);
        assert_eq!(since.lines(&record, &owner, &ours).await.unwrap(), want);
        // Kept, and still so once only another project's has moved.
        file(&record, &owner, &other, "Not ours either").await;
        assert_eq!(since.lines(&record, &owner, &ours).await.unwrap(), want);
        drop(record);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A quiet project's change, then more than is read of others': it is not
    /// said that nothing moved, as something did. It is said where the whole
    /// was read, and so is what moved.
    #[tokio::test]
    async fn a_quiet_project_is_never_told_nothing_moved_when_events_were_left_out() {
        const LIMIT: usize = 3;
        let (record, owner, _transcripts, dir) = kept("quiet", |_| {}).await;
        let quiet = project(&record, &owner, "Quiet").await;
        let still = project(&record, &owner, "Still").await;
        let busy = project(&record, &owner, "Busy").await;
        file(&record, &owner, &quiet, "Banner").await;
        for n in 0..LIMIT {
            file(&record, &owner, &busy, &format!("Busy {n}")).await;
        }
        let told = async |limit: usize, project: &ProjectId| SinceSeen::default().lines_of_newest(&record, &owner, project, limit).await.unwrap().1;
        assert_eq!(told(LIMIT, &quiet).await, [NOTHING_LATELY]);
        assert_eq!(told(LIMIT, &busy).await, ["Three tasks new: Busy 0, Busy 1 and Busy 2."]);
        // One more read is all of them: nothing is left out.
        assert_eq!(told(LIMIT + 1, &quiet).await, ["One task new: Banner."]);
        assert_eq!(told(LIMIT + 1, &still).await, [NOTHING]);
        drop(record);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Lines kept are not given again when so much came after them that not
    /// all of it was read: what was left out may be the project's own.
    #[tokio::test]
    async fn kept_lines_are_made_again_when_events_were_left_out() {
        let (record, owner, _transcripts, dir) = kept("left-out", |_| {}).await;
        let ours = project(&record, &owner, "Ours").await;
        let other = project(&record, &owner, "Another").await;
        let banner = file(&record, &owner, &ours, "Banner").await;
        let since = SinceSeen::default();
        let kept = since.lines_of_newest(&record, &owner, &ours, 3).await.unwrap().1;
        assert_eq!(kept, ["One task new: Banner."]);
        for n in 0..3 {
            file(&record, &owner, &other, &format!("Not ours {n}")).await;
        }
        assert_eq!(since.lines_of_newest(&record, &owner, &ours, 3).await.unwrap().1, kept, "all three read, and none ours");

        done(&record, &owner, "item.close", json!({ "item": banner, "proof": { "kind": "manual", "note": "done" } })).await;
        for n in 3..6 {
            file(&record, &owner, &other, &format!("Not ours {n}")).await;
        }
        let made = since.lines_of_newest(&record, &owner, &ours, 3).await.unwrap().1;
        assert_eq!(made, [NOTHING_LATELY], "the banner is no longer new, and its close was not read");
        // Read far enough back, it is said.
        assert_eq!(SinceSeen::default().lines(&record, &owner, &ours).await.unwrap().1, ["One task closed: Banner."]);
        drop(record);
        let _ = std::fs::remove_dir_all(dir);
    }
}
