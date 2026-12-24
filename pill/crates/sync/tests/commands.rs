//! Commands from a client: answered once, refused with the reason, and
//! applied in the order they were sent.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{ClientFrame, CommandFrame, Done, FeedFrame, Refused};
use pill_proto::command::*;
use pill_proto::*;

fn done(frame: &FeedFrame) -> Done {
    match frame {
        FeedFrame::Done(done) => done.clone(),
        other => panic!("not done: {other:?}"),
    }
}

fn refused(frame: &FeedFrame) -> Refused {
    match frame {
        FeedFrame::Refused(refused) => refused.clone(),
        other => panic!("not refused: {other:?}"),
    }
}

async fn answers(client: &mut Client, count: usize) {
    assert!(
        client.until(Duration::from_secs(20), |c| c.answers.len() >= count).await,
        "{} of {count} answers came",
        client.answers.len()
    );
}

fn titled(client: &Client, title: &str) -> usize {
    client.rows[2].values().filter(|row| matches!(row, AnyRow::Thread(thread) if thread.title == title)).count()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_command_is_answered_once_however_often_it_is_sent() {
    let hub = Hub::start(quick()).await;
    let project = hub.record.project("A launch");
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;

    let create = Command::ThreadCreate(new_thread(Some(&project), "Made by a client"));
    client.command("c-1", &create).await;
    answers(&mut client, 1).await;
    let first = done(&client.answers[0]);
    assert_eq!(first.id, "c-1");
    assert!(!first.again && first.rev > Revision::ZERO);
    assert!(matches!(&first.output, Output::Created { row } if row.kind == RowKind::Thread));
    // The change itself comes on the same line, in a batch.
    client.reach(first.rev).await;
    assert_eq!(titled(&client, "Made by a client"), 1);

    // The same again, three times: the first answer each time, and no
    // second thread.
    let at = hub.record.rev();
    for _ in 0..3 {
        client.command("c-1", &create).await;
    }
    answers(&mut client, 4).await;
    for answer in &client.answers[1..] {
        assert_eq!(answer, &client.answers[0]);
    }
    assert_eq!(hub.record.rev(), at, "a repeat changed the record");
    assert_eq!(hub.feed.stats().repeats, 3);

    // The same id for another command is refused, and says so.
    client.command("c-1", &Command::ThreadCreate(new_thread(Some(&project), "Another"))).await;
    answers(&mut client, 5).await;
    let reused = refused(&client.answers[4]);
    assert!(matches!(reused.rejected, Rejected::IdReused { .. }), "{:?}", reused.rejected);
    assert!(reused.reason.contains("c-1"), "{}", reused.reason);

    // After the hub starts again its feed remembers nothing. The record
    // does: the first answer once more, marked as a repeat.
    let hub = hub.again(quick()).await;
    let mut back = client.redial(hub.addr, "owner").await;
    back.catch_up().await;
    back.command("c-1", &create).await;
    answers(&mut back, 1).await;
    let again = done(&back.answers[0]);
    assert!(again.again);
    assert_eq!((again.rev, &again.output), (first.rev, &first.output));
    back.reach(hub.record.rev()).await;
    back.assert_holds(&hub.record);
    assert_eq!(titled(&back, "Made by a client"), 1);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_command_that_is_refused_says_why() {
    let hub = Hub::start(quick()).await;
    let project = hub.record.project("A launch");
    let thread = hub.record.thread(Some(&project), "A thread");
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    let at = hub.record.rev();

    // A row that is not there.
    let nowhere = ThreadId::from_ulid(ulid::Ulid::new());
    client
        .command("r-1", &Command::ThreadRename(ThreadRename { thread: nowhere.clone(), title: "A name".into() }))
        .await;
    // What the hub records of its own doing is not a client's to send.
    client
        .command("r-2", &Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: true, move_up_only_if_queued: false }))
        .await;
    // Arguments that are not the command's.
    client
        .send(ClientFrame::Cmd(CommandFrame {
            id: "r-3".into(),
            name: "thread.rename".into(),
            args: serde_json::json!({ "thread": 5 }),
            expect: Vec::new(),
            raw: None,
        }))
        .await;
    // A command there is none of.
    client
        .send(ClientFrame::Cmd(CommandFrame {
            id: "r-4".into(),
            name: "thread.explode".into(),
            args: serde_json::json!({}),
            expect: Vec::new(),
            raw: None,
        }))
        .await;
    // A row that has moved on since the client saw it.
    let row = RowRef::new(RowKind::Thread, thread.to_string());
    let renamed = serde_json::to_value(Command::ThreadRename(ThreadRename { thread: thread.clone(), title: "Mine".into() }))
        .unwrap();
    client
        .send(ClientFrame::Cmd(CommandFrame {
            id: "r-5".into(),
            name: "thread.rename".into(),
            args: renamed["args"].clone(),
            expect: vec![Expect { row: row.clone(), rev: Revision(1) }],
            raw: None,
        }))
        .await;
    answers(&mut client, 5).await;

    let all: Vec<Refused> = client.answers.iter().map(refused).collect();
    assert_eq!(all.iter().map(|refused| refused.id.as_str()).collect::<Vec<_>>(), ["r-1", "r-2", "r-3", "r-4", "r-5"]);
    assert!(matches!(&all[0].rejected, Rejected::NotFound { row } if row.id == nowhere.to_string()), "{:?}", all[0]);
    assert!(all[0].reason.contains("does not exist"), "{}", all[0].reason);
    assert!(matches!(&all[1].rejected, Rejected::HubOnly { command } if command == "hub.turn_wanted"), "{:?}", all[1]);
    assert!(matches!(&all[2].rejected, Rejected::Invalid { .. }), "{:?}", all[2]);
    assert!(all[2].reason.contains("thread.rename"), "{}", all[2].reason);
    assert!(matches!(&all[3].rejected, Rejected::Invalid { .. }), "{:?}", all[3]);
    // It comes back with the row as it is now, so the client can show it.
    assert!(
        matches!(&all[4].rejected, Rejected::Expect { current } if current.len() == 1 && current[0].row == row),
        "{:?}",
        all[4]
    );
    for refused in &all {
        assert!(!refused.reason.is_empty());
    }
    assert_eq!(hub.record.rev(), at, "a refused command changed the record");

    // A refusal is an answer like any other: the same id again gets it
    // again.
    client
        .command("r-1", &Command::ThreadRename(ThreadRename { thread: nowhere, title: "A name".into() }))
        .await;
    answers(&mut client, 6).await;
    assert_eq!(client.answers[5], client.answers[0]);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn commands_made_while_away_are_applied_in_the_order_they_were_sent() {
    let hub = Hub::start(quick()).await;
    let project = hub.record.project("A launch");
    let outcome = hub.record.outcome(&project, "The announcement is out");

    // A client that was away says hello and at once sends what it made
    // meanwhile, without waiting for any answer. Each depends on the one
    // before: a thread under an id the client chose, its new name, that
    // the member has looked at it, and items filed one after another.
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    let thread = ThreadId::from_ulid(ulid::Ulid::new());
    let mut create = new_thread(Some(&project), "Made while away");
    create.id = Some(thread.clone());
    client.command("o-1", &Command::ThreadCreate(create)).await;
    client
        .command("o-2", &Command::ThreadRename(ThreadRename { thread: thread.clone(), title: "Named while away".into() }))
        .await;
    client.command("o-3", &Command::ThreadSeen(ThreadSeen { thread: thread.clone(), rev: Revision(1) })).await;
    for n in 0..200 {
        client.command(&format!("i-{n}"), &Command::ItemFile(item_under(&outcome, &format!("Item {n}")))).await;
    }
    answers(&mut client, 203).await;

    // Each was done, in the order sent, each at a later revision.
    let all: Vec<Done> = client.answers.iter().map(done).collect();
    let mut ids = vec!["o-1".to_string(), "o-2".into(), "o-3".into()];
    ids.extend((0..200).map(|n| format!("i-{n}")));
    assert_eq!(all.iter().map(|done| done.id.clone()).collect::<Vec<_>>(), ids);
    assert!(all.windows(2).all(|pair| pair[0].rev < pair[1].rev), "the revisions do not rise");
    assert_eq!(all.last().map(|done| done.rev), Some(hub.record.rev()));

    client.reach(hub.record.rev()).await;
    client.assert_holds(&hub.record);
    assert_eq!(titled(&client, "Named while away"), 1);
    // The items are in the order they were filed.
    let mut items: Vec<&Item> = client.rows[1]
        .values()
        .filter_map(|row| match row {
            AnyRow::Item(item) => Some(item),
            _ => None,
        })
        .collect();
    items.sort_by_key(|item| item.created_rev);
    let titles: Vec<&str> = items.iter().map(|item| item.title.as_str()).collect();
    let expected: Vec<String> = (0..200).map(|n| format!("Item {n}")).collect();
    assert_eq!(titles, expected.iter().map(String::as_str).collect::<Vec<_>>());
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_command_is_applied_as_the_member_whose_device_sent_it() {
    let hub = Hub::start(quick()).await;
    let thread = hub.record.thread(None, "A thread");
    // A second device of the one member.
    hub.tokens.pair("phone", &hub.record.owner);
    let mut desk = Client::dial(hub.addr, hello("owner")).await;
    let mut phone = Client::dial(hub.addr, hello("phone")).await;
    desk.catch_up().await;
    phone.catch_up().await;
    assert_eq!(phone.member, Some(hub.record.owner.clone()));

    let seen = Command::ThreadSeen(ThreadSeen { thread: thread.clone(), rev: hub.record.rev() });
    phone.command("s-1", &seen).await;
    answers(&mut phone, 1).await;
    done(&phone.answers[0]);
    // An id is the workspace's, not a device's. The same id from the other
    // device is the same command and gets the first answer; with other
    // contents it is refused.
    desk.command("s-1", &seen).await;
    desk.command("s-1", &Command::ThreadRename(ThreadRename { thread: thread.clone(), title: "Renamed".into() })).await;
    answers(&mut desk, 2).await;
    assert_eq!(done(&desk.answers[0]).rev, done(&phone.answers[0]).rev);
    assert!(matches!(refused(&desk.answers[1]).rejected, Rejected::IdReused { .. }), "{:?}", desk.answers[1]);
    desk.command("s-2", &Command::ThreadRename(ThreadRename { thread: thread.clone(), title: "Renamed".into() })).await;
    answers(&mut desk, 3).await;
    done(&desk.answers[2]);

    desk.reach(hub.record.rev()).await;
    phone.reach(hub.record.rev()).await;
    desk.assert_holds(&hub.record);
    phone.assert_holds(&hub.record);
    // The look is the member's, and both devices hold it.
    let looked = |client: &Client| {
        client.rows[2]
            .values()
            .filter_map(|row| match row {
                AnyRow::Seen(seen) => Some(seen.member.clone()),
                _ => None,
            })
            .collect::<Vec<MemberId>>()
    };
    assert_eq!(looked(&phone), vec![hub.record.owner.clone()]);
    assert_eq!(looked(&desk), looked(&phone));
    assert_eq!(titled(&phone, "Renamed"), 1);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_device_whose_access_is_taken_away_is_cut_off_at_once_and_nothing_more_of_it_is_applied() {
    let hub = Hub::start(quick()).await;
    let thread = hub.record.thread(None, "A thread");
    hub.tokens.pair("phone", &hub.record.owner);
    let mut desk = Client::dial(hub.addr, hello("owner")).await;
    let mut phone = Client::dial(hub.addr, hello("phone")).await;
    desk.catch_up().await;
    phone.catch_up().await;

    // The phone's access is taken away while its line is open: it is told
    // why, at once, and the line ends.
    let device = hub.tokens.revoke("phone");
    assert_eq!(hub.feed.revoke("dev_nobody", "no such device"), 0, "a device with no line open cuts nothing");
    let started = std::time::Instant::now();
    assert_eq!(hub.feed.revoke(&device, "the device was signed out"), 1);
    assert!(phone.until(Duration::from_secs(5), |c| c.bye.is_some()).await, "a goodbye in time");
    let told = started.elapsed();
    let bye = phone.bye.clone().unwrap();
    assert_eq!((bye.why, bye.reason.as_str()), (pill_proto::client::ByeWhy::Token, "the device was signed out"));
    // Then the WebSocket's own close, with the reason: a client that
    // missed the goodbye still knows why.
    assert!(phone.until(Duration::from_secs(5), |c| c.closed).await, "the line ends");
    let cut = started.elapsed();
    assert_eq!(phone.close, Some((4001, "the device was signed out".to_owned())));
    assert!(cut < Duration::from_millis(500), "{cut:?}");
    eprintln!("a revoked device was told {told:?} and its line closed {cut:?} after the hub said so");

    // What it sends now is not applied; dialling again it is refused.
    phone.command("p-1", &Command::ThreadRename(ThreadRename { thread: thread.clone(), title: "From a revoked phone".into() })).await;
    let mut again = Client::dial(hub.addr, hello("phone")).await;
    assert!(again.until(Duration::from_secs(5), |c| c.bye.is_some()).await);
    assert_eq!(again.bye.clone().unwrap().why, pill_proto::client::ByeWhy::Token);
    assert!(again.until(Duration::from_secs(5), |c| c.closed).await);
    assert_eq!(again.close.as_ref().map(|close| close.0), Some(4001), "refused at its hello with the same close");

    // The other device goes on.
    desk.command("d-1", &Command::ThreadRename(ThreadRename { thread: thread.clone(), title: "From the desk".into() })).await;
    answers(&mut desk, 1).await;
    desk.reach(done(&desk.answers[0]).rev).await;
    desk.assert_holds(&hub.record);
    assert_eq!(titled(&desk, "From the desk"), 1);
    assert_eq!(titled(&desk, "From a revoked phone"), 0);
    hub.stop();
}
