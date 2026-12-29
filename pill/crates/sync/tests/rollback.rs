//! A record put back to an earlier copy after an update failed. A client
//! that caught up with the failed run holds rows the record never had, and a
//! revision the record may be long past when it dials again: it takes
//! everything afresh, and one that holds nothing of that run does not.

mod common;

use std::path::PathBuf;
use std::time::Duration;

use common::*;
use pill_proto::client::{BoardWatch, ClientFrame, FeedFrame, GetRequest, Have, Hello, Wanted};
use pill_proto::command::*;
use pill_proto::*;
use pill_record::SqliteStore;
use pill_sync::Config;

/// A record in a file, so a copy of it can be made and opened.
struct Kept {
    dir: PathBuf,
    record: Record,
}

impl Drop for Kept {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Kept {
    fn new(name: &str) -> Kept {
        let dir = std::env::temp_dir().join(format!("pill-sync-rollback-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let record = Record::new(SqliteStore::open(dir.join("record.db")).unwrap());
        Kept { dir, record }
    }

    /// The copy made before an update.
    fn copy(&self) -> SqliteStore {
        let copy = self.dir.join("copy.db");
        rusqlite::Connection::open(self.dir.join("record.db")).unwrap().execute("VACUUM INTO ?1", [copy.to_str().unwrap()]).unwrap();
        SqliteStore::open(copy).unwrap()
    }
}

async fn over(record: Record, config: Config) -> Hub {
    Hub::over(record, Store::default(), Tokens::default(), config, None).await
}

fn post(body: &str) -> Command {
    Command::BoardPost(BoardPostArgs { channel: Some("dev/hub".into()), body: body.into(), ..BoardPostArgs::default() })
}

fn watch(project: &ProjectId, after: u64, rev: Revision) -> ClientFrame {
    ClientFrame::Board(BoardWatch { project: Some(project.clone()), scope: Some("*".into()), after: Some(after), rev: Some(rev) })
}

async fn dial_at(hub: &Hub, have: Revision) -> Client {
    let mut client = Client::dial(hub.addr, Hello { have: Have::all(have), ..hello("owner") }).await;
    client.catch_up().await;
    client
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_client_of_the_failed_run_takes_everything_afresh_and_no_other_does() {
    let kept = Kept::new("rows");
    let project = kept.record.project("A launch");
    let thread = kept.record.thread(Some(&project), "Worker");
    let hub = over(kept.record.clone(), quick()).await;
    let mut before = Client::dial(hub.addr, hello("owner")).await;
    before.catch_up().await;
    before.reach(kept.record.rev()).await;
    let (copy, restored) = (kept.copy(), kept.record.rev());

    // The failed run: a thread the record never had, and a name it lost.
    let ghost = kept.record.thread(Some(&project), "Ghost");
    kept.record.rename(&thread, "Renamed in the failed run");
    for n in 0..10 {
        kept.record.rename(&ghost, &format!("Ghost {n}"));
    }
    let mut probation = Client::dial(hub.addr, hello("owner")).await;
    probation.catch_up().await;
    probation.reach(kept.record.rev()).await;
    let lost = kept.record.rev();
    assert_eq!((before.have, probation.have), (Have::all(restored), Have::all(lost)), "the premise");
    hub.stop();

    let record = kept.record.put_back(copy);
    let floor = Revision(lost.0 + 1);
    assert_eq!(record.rev(), floor);
    let hub = over(record.clone(), quick()).await;
    // One that dials before anything is written is at the floor itself.
    let mut early = Client::dial(hub.addr, hello("owner")).await;
    assert_eq!(early.catch_up().await, floor);

    // The record goes on past every revision the failed run gave.
    let other = record.thread(Some(&project), "Since the rollback");
    for n in 0..5 {
        record.rename(&other, &format!("Since {n}"));
    }
    assert!(record.rev() > floor);
    hub.level().await;

    let ghost = RowRef::new(RowKind::Thread, ghost.to_string());
    let threads = place(RowKind::Thread).unwrap();
    assert!(probation.rows[threads].contains_key(&ghost), "the premise");
    let mut probation = probation.redial(hub.addr, "owner").await;
    probation.catch_up().await;
    assert_eq!(probation.resets.len(), SyncCollection::ALL.len(), "{:?}", probation.resets);
    assert!(!probation.rows[threads].contains_key(&ghost));
    probation.assert_holds(&record);
    // Once: from here on it is told what changed.
    record.rename(&thread, "Renamed since");
    hub.level().await;
    let mut probation = probation.redial(hub.addr, "owner").await;
    probation.catch_up().await;
    assert!(probation.resets.is_empty(), "{:?}", probation.resets);
    probation.assert_holds(&record);

    for client in [before, early] {
        let had = client.have;
        let mut client = client.redial(hub.addr, "owner").await;
        client.catch_up().await;
        assert!(client.resets.is_empty(), "from {had:?}: {:?}", client.resets);
        client.assert_holds(&record);
    }
    // Either end of the dead ones, and the first past each.
    for (at, afresh) in [(restored, false), (Revision(restored.0 + 1), true), (lost, true), (floor, false)] {
        assert_eq!(dial_at(&hub, at).await.resets.len(), if afresh { 3 } else { 0 }, "at {at}");
    }
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_board_read_in_the_failed_run_is_read_afresh() {
    let kept = Kept::new("board");
    let project = kept.record.project("A launch");
    let thread = kept.record.thread(Some(&project), "Worker");
    let worker = || Actor::Thread { thread: thread.clone() };
    kept.record.ok(worker(), post("one"));
    kept.record.ok(worker(), post("two"));
    let (copy, restored) = (kept.copy(), kept.record.rev());
    for n in 0..3 {
        kept.record.ok(worker(), post(&format!("lost {n}")));
    }
    let lost = kept.record.rev();

    let record = kept.record.put_back(copy);
    for n in 0..3 {
        record.ok(worker(), post(&format!("since {n}")));
    }
    let hub = over(record.clone(), quick()).await;
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.send(watch(&project, 5, lost)).await;
    assert!(client.until(Duration::from_secs(5), |c| !c.board_gaps.is_empty()).await, "the client is told a gap");
    let gap = client.board_gaps[0].clone();
    assert_eq!((gap.from, gap.to, gap.rev), (6, 5, record.rev()), "from past the head: the newest page, in place of what it holds");
    assert!(client.board_frames.is_empty(), "never as changes alone");
    // Live from there.
    record.ok(worker(), post("live"));
    assert!(client.until(Duration::from_secs(5), |c| c.board_frames.iter().any(|f| f.msgs.iter().any(|m| m.seq == 6))).await);
    assert_eq!(client.board_gaps.len(), 1);

    // One that read it before the failed run is sent what changed.
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.send(watch(&project, 2, restored)).await;
    assert!(client.until(Duration::from_secs(5), |c| !c.board_frames.is_empty()).await);
    assert_eq!(client.board_frames[0].msgs.iter().map(|m| m.seq).collect::<Vec<_>>(), [3, 4, 5, 6]);
    assert!(client.board_gaps.is_empty());
    hub.stop();
}

/// A client reads a board from the record, which the feed's copy may be far
/// behind: its revision is no lost one's, and its closed items are read from
/// it. One the record is not at is.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_board_read_a_moment_ago_is_no_gap() {
    let hub = Hub::start(Config { batch: Duration::from_millis(2_500), ..quick() }).await;
    let project = hub.record.project("A launch");
    let thread = hub.record.thread(Some(&project), "Worker");
    let worker = Actor::Thread { thread };
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    hub.level().await;
    // The first goes out at once; the copy waits a batch for the second.
    hub.record.ok(worker.clone(), post("one"));
    hub.level().await;
    hub.record.ok(worker, post("two"));
    let read_at = hub.record.rev();
    assert!(hub.feed.stats().rev < read_at, "the premise: the copy is behind");
    client.send(watch(&project, 2, read_at)).await;
    client.send(ClientFrame::Get(GetRequest { req: 1, what: Wanted::ClosedItems { project: project.clone(), since: read_at } })).await;
    // Longer than one ahead of the record is waited for.
    client.read_for(Duration::from_millis(1_400)).await;
    assert!(hub.feed.stats().rev < read_at, "the premise: the copy is behind all the while");
    assert!(client.board_gaps.is_empty() && client.board_frames.is_empty(), "{:?}", client.board_gaps);
    let Some(FeedFrame::Got(got)) = client.replies.get(&1) else { panic!("{:?}", client.replies.get(&1)) };
    assert!(got.rows.is_empty(), "{:?}", got.rows);

    client.send(watch(&project, 2, Revision(read_at.0 + 1_000))).await;
    assert!(client.until(Duration::from_secs(5), |c| !c.board_gaps.is_empty()).await);
    assert_eq!((client.board_gaps[0].from, client.board_gaps[0].to), (3, 2));
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn closed_items_asked_for_from_a_lost_revision_are_all_given() {
    let kept = Kept::new("closed");
    let project = kept.record.project("A launch");
    let outcome = kept.record.outcome(&project, "Ready");
    let (a, b) = (kept.record.item(&outcome, "Venue"), kept.record.item(&outcome, "Poster"));
    kept.record.close(&a);
    let (copy, restored) = (kept.copy(), kept.record.rev());
    kept.record.close(&b);
    let lost = kept.record.rev();

    let record = kept.record.put_back(copy);
    record.close(&b);
    let hub = over(record.clone(), quick()).await;
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    let floor = Revision(lost.0 + 1);
    for (req, since, want) in [(1, lost, vec![&a, &b]), (2, restored, vec![&b]), (3, floor, vec![&b]), (4, record.rev(), vec![]), (5, Revision(record.rev().0 + 1_000), vec![&a, &b])] {
        client.send(ClientFrame::Get(GetRequest { req, what: Wanted::ClosedItems { project: project.clone(), since } })).await;
        assert!(client.until(Duration::from_secs(5), |c| c.replies.contains_key(&req)).await);
        let Some(FeedFrame::Got(got)) = client.replies.get(&req) else { panic!("{:?}", client.replies.get(&req)) };
        let mut ids: Vec<String> = got.rows.iter().map(|row| row.row_ref().id).collect();
        let mut want: Vec<String> = want.into_iter().map(ToString::to_string).collect();
        ids.sort();
        want.sort();
        assert_eq!(ids, want, "since {since}");
    }
    hub.stop();
}
