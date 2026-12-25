//! Whose threads the owner's yes to a `spend` lets pay with it, beside the
//! one that asked (`PartAnswer::approved_for`): the project the ask and its
//! asker were both in as he said it, written by the record with the yes, and
//! never moved after, wherever the ask, its item or its asker go.
//!
//! Run with `cargo test -p pill-record --test spend_approved_for`.

mod common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::SqliteStore;
use serde_json::json;

/// An ask for a purchase, open until its question is answered too.
fn raised(w: &mut World, thread: Option<&ThreadId>, item: Option<&ItemId>) -> AskId {
    let parts = json!([
        { "id": "pay", "kind": "spend", "vendor": "An airline", "item": "A flight", "amount": 25000, "currency": "EUR", "how_often": "once" },
        { "id": "go", "kind": "approve", "action": "Book the seat", "does": "Holds the seat by the window", "where": "The airline's site", "undo": "Release the seat", "required": false },
        { "id": "why", "kind": "text", "question": "Which seat?" }
    ]);
    let ask = json!({ "title": "Pay for the flight", "context": "The flight is held until tonight and needs paying for.", "thread": thread, "item": item, "parts": parts });
    made(&w.ok(w.member(), Command::AskRaise(serde_json::from_value(ask).unwrap())))
}

fn answered(w: &mut World, ask: &AskId, part: &str, kind: &str) {
    let answer = json!({ "ask": ask, "part": part, "value": { "kind": kind }, "through": "web" });
    w.ok(w.member(), Command::AskAnswer(serde_json::from_value(answer).unwrap()));
}

fn approved_for(w: &World, ask: &AskId, part: &str) -> Option<KeptFor> {
    w.ask(ask).part(part).and_then(|part| part.answer.as_ref()).expect("answered").approved_for.clone()
}

fn item_to(w: &mut World, item: &ItemId, project: &ProjectId) {
    w.ok(w.member(), Command::ItemMove(ItemMove { item: item.clone(), outcome: None, project: Some(project.clone()), rank: None }));
}

fn thread_to(w: &mut World, thread: &ThreadId, project: Option<&ProjectId>) {
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: thread.clone(), project: project.cloned() }));
}

#[test]
fn a_yes_to_a_spend_is_for_the_project_its_asker_and_its_ask_are_in() {
    let mut w = World::new();
    let (p, q) = (w.project("Launch"), w.project("Elsewhere"));
    let (in_p, in_q, home) = (w.thread(Some(&p), "Launch work"), w.thread(Some(&q), "Other work"), w.thread(None, "Plan the week"));
    let outcome = w.outcome(&p, "Ship");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Buy the plan"));
    let of_p = Some(KeptFor::Project { project: p.clone() });
    let nobodys = Some(KeptFor::Workspace {});
    for (who, thread, about, pin) in [
        ("its own thread", Some(&in_p), None, &of_p),
        ("its own thread, about its item", Some(&in_p), Some(&item), &of_p),
        ("no thread, about its item", None, Some(&item), &of_p),
        ("another project's thread, about its item", Some(&in_q), Some(&item), &nobodys),
        ("a thread outside projects, about its item", Some(&home), Some(&item), &nobodys),
        ("a thread outside projects", Some(&home), None, &nobodys),
        ("no thread and no item", None, None, &nobodys),
    ] {
        let ask = raised(&mut w, thread, about);
        answered(&mut w, &ask, "pay", "yes");
        assert_eq!(&approved_for(&w, &ask, "pay"), pin, "{who}");
        // No other part's yes says so, nor a no.
        answered(&mut w, &ask, "go", "yes");
        assert_eq!(approved_for(&w, &ask, "go"), None, "{who}");
        let ask = raised(&mut w, thread, about);
        answered(&mut w, &ask, "pay", "no");
        assert_eq!(approved_for(&w, &ask, "pay"), None, "{who}");
    }

    // Written once: neither its item's move nor its asker's changes it.
    let ask = raised(&mut w, Some(&in_p), Some(&item));
    answered(&mut w, &ask, "pay", "yes");
    item_to(&mut w, &item, &q);
    assert_eq!(w.ask(&ask).project, Some(q.clone()), "the premise: re-filed");
    assert_eq!(approved_for(&w, &ask, "pay"), of_p);
    let ask = raised(&mut w, Some(&home), None);
    answered(&mut w, &ask, "pay", "yes");
    thread_to(&mut w, &home, Some(&p));
    assert_eq!(w.ask(&ask).project, Some(p), "the premise: re-filed");
    assert_eq!(approved_for(&w, &ask, "pay"), nobodys);
}

/// A yes from before it was written is given none as its ask is re-filed:
/// where its asker and its ask are by then tells nothing of where they were.
#[test]
fn re_filing_an_ask_never_says_whose_an_older_yes_was() {
    let dir = std::env::temp_dir().join(format!("pill-spend-approved-for-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let (p, q) = (w.project("Launch"), w.project("Elsewhere"));
    let (in_p, home) = (w.thread(Some(&p), "Launch work"), w.thread(None, "Plan the week"));
    let outcome = w.outcome(&p, "Ship");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Buy the plan"));
    let asks = [raised(&mut w, Some(&in_p), Some(&item)), raised(&mut w, Some(&home), None)];
    let raw = rusqlite::Connection::open(&path).unwrap();
    for ask in &asks {
        answered(&mut w, ask, "pay", "yes");
        assert_eq!(raw.execute("UPDATE r_ask SET body = json_remove(body, '$.parts[0].answer.approved_for') WHERE id = ?1", [ask.as_str()]).unwrap(), 1);
        assert_eq!(approved_for(&w, ask, "pay"), None, "the premise: nothing written");
    }
    item_to(&mut w, &item, &q);
    thread_to(&mut w, &home, Some(&p));
    for (ask, now_in) in asks.iter().zip([q, p]) {
        assert_eq!(w.ask(ask).project, Some(now_in), "the premise: re-filed");
        assert_eq!(approved_for(&w, ask, "pay"), None);
    }
    drop((w, raw));
    let _ = std::fs::remove_dir_all(dir);
}
