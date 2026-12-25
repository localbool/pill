//! A member's message waiting in a thread's queue is named with the command
//! it came with (`sent_with`): a device tells the copy of its own send by
//! that, never by the words alone. Only messages still waiting are named.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

fn row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

/// Sends `text` to `thread` as the member, under the command id `id`, as a device does.
fn send_as(w: &mut World, id: &str, thread: &ThreadId, text: &str) {
    let command = Command::ThreadSend(ThreadText { thread: thread.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None });
    w.store.apply(&Envelope::new(id, w.member(), command), w.now).unwrap_or_else(|refused| panic!("{refused}"));
}

#[test]
fn each_members_message_is_named_with_its_command_while_it_waits() {
    let mut w = World::new();
    let thread = w.thread(None, "A thread");
    send_as(&mut w, "from-the-laptop", &thread, "continue");
    w.pass(1);
    send_as(&mut w, "from-the-phone", &thread, "continue");
    let r = row(&w, &thread);
    let ids: Vec<String> = r.queued.iter().map(|m| m.id.clone()).collect();
    assert_eq!(ids.len(), 2);
    assert_eq!(r.sent_with.get(&ids[0]).map(String::as_str), Some("from-the-laptop"), "{:?}", r.sent_with);
    assert_eq!(r.sent_with.get(&ids[1]).map(String::as_str), Some("from-the-phone"), "{:?}", r.sent_with);
    assert_eq!(r.sent_with.len(), 2);

    // On the wire: named by the message's id, beside the queue.
    let json = serde_json::to_value(&r).unwrap();
    assert_eq!(json["sent_with"][&ids[0]], "from-the-laptop");

    // Delivered: its name goes with it.
    w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: ids[0].clone() })).unwrap();
    let r = row(&w, &thread);
    assert_eq!(r.sent_with.keys().cloned().collect::<Vec<_>>(), vec![ids[1].clone()]);

    // Cancelled by the member: the same.
    w.ok(w.member(), Command::ThreadQueuedCancel(QueuedOne { thread: thread.clone(), message: ids[1].clone() }));
    let r = row(&w, &thread);
    assert!(r.queued.is_empty() && r.sent_with.is_empty(), "{:?} {:?}", r.queued, r.sent_with);
    // Nothing named, nothing written.
    assert!(serde_json::to_value(&r).unwrap().get("sent_with").is_none());
}

#[test]
fn a_thread_row_from_before_reads_with_nothing_named() {
    let mut w = World::new();
    let thread = w.thread(None, "A thread");
    let mut json = serde_json::to_value(row(&w, &thread)).unwrap();
    json.as_object_mut().unwrap().remove("sent_with");
    let read: Thread = serde_json::from_value(json).unwrap();
    assert!(read.sent_with.is_empty());
}
