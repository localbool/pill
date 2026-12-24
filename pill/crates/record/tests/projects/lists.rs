//! What a second device needs to start where the member is: his seen marks
//! for What changed and Needs you, kept on the record and synced, and each
//! routine's newest runs, synced so Runs shows the last result.
//!
//! Run with `cargo test -p pill-record --test projects lists::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore, RUNS_HELD};

const MINUTE: Millis = 60_000;

fn seen(list: SeenList, rev: Revision) -> Command {
    Command::MemberSeen(MemberSeen { list, rev })
}

fn made<T: std::str::FromStr>(applied: &Applied) -> T
where
    T::Err: std::fmt::Debug,
{
    match &applied.output {
        Output::Created { row } => row.id.parse().unwrap(),
        other => panic!("expected a row, got {other:?}"),
    }
}

/// The member reads What changed on his phone; the mark is his, on the
/// record, and a device that catches up is sent it. A thread marks nothing
/// read for him, and a mark never goes back.
#[test]
fn a_lists_seen_mark_is_the_members_on_every_device() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Print quotes");
    let now = w.store.revision();
    let done = w.ok(w.member(), seen(SeenList::WhatChanged, now));
    assert_eq!(events_of(&done.events, EventKind::ListSeen).len(), 1);
    // A thread's mark of the Inbox is asked of the member (TP-3), never
    // written by the thread.
    assert!(matches!(
        w.ok(World::agent(&worker), seen(SeenList::NeedsYou, now)).output,
        Output::Raised { .. }
    ));
    assert!(matches!(
        w.ok(w.member(), seen(SeenList::WhatChanged, Revision(1)))
            .output,
        Output::Skipped { .. }
    ));
    // Nobody has seen past where the record is.
    w.ok(w.member(), seen(SeenList::NeedsYou, Revision(1_000_000)));
    let member = w.member().member().cloned().unwrap();
    let marks: Vec<Seen> = w
        .store
        .changes_since(SyncCollection::Threads, Revision::ZERO)
        .unwrap()
        .into_iter()
        .filter_map(|change| match change {
            Change::Put {
                row: AnyRow::Seen(seen),
            } if seen.list.is_some() => Some(seen),
            _ => None,
        })
        .collect();
    assert_eq!(marks.len(), 2, "{marks:?}");
    let changed = marks
        .iter()
        .find(|m| m.list == Some(SeenList::WhatChanged))
        .unwrap();
    assert_eq!(
        (changed.member.clone(), changed.seen_rev),
        (member, Revision(now.0.min(w.store.revision().0)))
    );
    assert_eq!(changed.row, SeenList::WhatChanged.row());
    let needs = marks
        .iter()
        .find(|m| m.list == Some(SeenList::NeedsYou))
        .unwrap();
    assert!(needs.seen_rev < w.store.revision());

    // Read further later, the mark moves on.
    w.thread(Some(&launch), "Book the venue");
    let later = w.store.revision();
    let moved = w.ok(w.member(), seen(SeenList::WhatChanged, later));
    assert!(matches!(moved.output, Output::Done), "{:?}", moved.output);
    assert_eq!(events_of(&moved.events, EventKind::ListSeen).len(), 1);
}

/// A routine runs a dozen times: devices hold its newest ten runs, and the
/// two that fell out are sent as gone.
#[test]
fn each_routines_newest_runs_are_synced() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let chat: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            id: None,
            name: "The team chat".into(),
            reader: "blob:reader-1".into(),
            runs_on: RunsOn::Kind { kind: "any".into() },
            declares: Declares {
                reads: vec![Readable {
                    what: "#launch".into(),
                    options: Vec::new(),
                }],
                ..Declares::default()
            },
            credential: Some("team-chat".into()),
            kind: None,
            backend: ConnectionBackend::Reader,
            summary: None,
            use_when: None,
            reach: None,
            reader_text: None,
        }),
    ));
    w.hub(Command::HubConnectionChecked(ConnectionChecked {
        connection: chat.clone(),
        version: 1,
        state: ConnectionState::Ok,
        reason: None,
    }))
    .unwrap();
    let sweep: RoutineId = made(&w.ok(
        w.member(),
        Command::RoutineCreate(RoutineCreate {
            id: None,
            scope: Scope::Project {
                project: launch.clone(),
            },
            name: "Sweep the launch chat".into(),
            note: String::new(),
            reads: Some(Reads {
                connection: chat.clone(),
                what: "#launch".into(),
            }),
            when: RoutineWhen::Every {
                interval: 15 * MINUTE,
            },
            does: RoutineDoes::File { outcome: None },
            settings: RoutineSettings::default(),
            gate: None,
        }),
    ));
    let mut runs: Vec<RunId> = Vec::new();
    for n in 0..12 {
        let run: RunId = made(
            &w.hub(Command::HubRunStarted(RunStart {
                id: None,
                routine: sweep.clone(),
                asked: true,
                cause: None,
            }))
            .unwrap(),
        );
        w.hub(Command::HubRunEnded(RunEnd {
            run: run.clone(),
            result: RunResult::Ok,
            counts: RunCounts::default(),
            summary: format!("Run {n}"),
            error: None,
            items: Vec::new(),
            position: None,
        }))
        .unwrap();
        runs.push(run);
        w.pass(16 * MINUTE);
    }
    let changes = w
        .store
        .changes_since(SyncCollection::Open, Revision::ZERO)
        .unwrap();
    let held: Vec<RunId> = changes
        .iter()
        .filter_map(|change| match change {
            Change::Put {
                row: AnyRow::Run(run),
            } => Some(run.id.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(held.len(), RUNS_HELD as usize, "{held:?}");
    assert!(held.iter().all(|run| runs[2..].contains(run)));
    let gone: Vec<String> = changes
        .iter()
        .filter_map(|change| match change {
            Change::Gone { row, .. } if row.kind == RowKind::Run => Some(row.id.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(gone, [runs[0].to_string(), runs[1].to_string()]);
    // The last run's result is there for Runs to show.
    let last = w.store.find::<Run>(runs[11].as_str()).unwrap().unwrap();
    assert_eq!(
        (last.result, last.summary.as_str()),
        (Some(RunResult::Ok), "Run 11")
    );
}
