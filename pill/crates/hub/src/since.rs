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

use std::collections::HashMap;
use std::sync::Mutex;

use pill_proto::{Event, EventKind, Item, MemberId, Outcome, ProjectId, Revision, RowKind, RowRef, Seen, SeenList};
use pill_record::{RecordStore, SqliteStore, StoreError};

use crate::record::Record;

/// The most lines given.
const LINES: usize = 3;
/// The most names a line lists.
const NAMES: usize = 3;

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
                    let newer = store.events_since(kept.at)?;
                    if !about(store, &of, &newer)? {
                        return Ok(Kept { at: now, ..kept });
                    }
                }
                let events = store.events_since(seen)?;
                Ok(Kept { seen, at: now, lines: say(store, &of, &events)? })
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

/// Whether any of these events is about the project's tasks or outcomes.
fn about(store: &SqliteStore, project: &ProjectId, events: &[Event]) -> Result<bool, StoreError> {
    for event in events {
        if counted(event.kind) && in_project(store, project, &event.row)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn counted(kind: EventKind) -> bool {
    matches!(kind, EventKind::ItemFiled | EventKind::ItemClosed | EventKind::ItemStuck | EventKind::ItemClaimed | EventKind::ItemReopened | EventKind::OutcomeClosed | EventKind::OutcomeOffered)
}

fn in_project(store: &SqliteStore, project: &ProjectId, row: &RowRef) -> Result<bool, StoreError> {
    Ok(match row.kind {
        RowKind::Item => store.find::<Item>(&row.id)?.is_some_and(|item| item.project.as_ref() == Some(project)),
        RowKind::Outcome => store.find::<Outcome>(&row.id)?.is_some_and(|outcome| &outcome.project == project),
        _ => false,
    })
}

/// The lines, from the events after the mark: each task and outcome named
/// once, by what last became of it.
fn say(store: &SqliteStore, project: &ProjectId, events: &[Event]) -> Result<Vec<String>, StoreError> {
    let mut last: HashMap<String, (EventKind, RowRef)> = HashMap::new();
    let mut order = Vec::new();
    for event in events.iter().filter(|event| counted(event.kind)) {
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
        lines.push("Nothing moved since you last looked.".into());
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
}
