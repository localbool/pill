//! A thread's list of tools its node did not take, with a stand-in node.
//!
//! A node notes every order it carries out, a failed one too, and answers
//! the same order again from that note. So a list the node did not take (a
//! thread it could not make, a store it could not write) goes again under a
//! new name, and its order under a new id: never the failed one, which the
//! node would answer as failed again while the thread ran with no tools.
//! The hub never takes the failed name as what the node holds, nor gives it
//! as the thread's list's name. So too for a node that takes lists by their
//! hash, as every node of this build does; one that says it does not hold
//! the list named is sent it whole, under a new name too.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{tool_catalog_hash, Applied, HubFrame, NodeFrame, ToolsOrder, ToolsRef, TurnOutcome, TOOL_CATALOG_FEATURE, TOOL_CATALOG_MISSING};
use serde_json::json;

const QUICK: Duration = Duration::from_secs(10);

/// What the node says of a list of tools it is sent.
#[derive(Clone, Copy)]
enum Answer {
    /// It holds it now.
    Take,
    /// It could not take it, for a reason of its own.
    Refuse,
    /// It does not hold the list the order names by its hash.
    Missing,
}

/// A thread's list of tools as its node was sent it: whole, or by the hash
/// of a list sent before.
#[derive(Debug)]
enum Sent {
    Whole(ToolsOrder),
    ByHash(ToolsRef),
}

impl Sent {
    fn whole(self) -> ToolsOrder {
        match self {
            Sent::Whole(order) => order,
            Sent::ByHash(named) => panic!("by its hash, not whole: {named:?}"),
        }
    }

    fn by_hash(self) -> ToolsRef {
        match self {
            Sent::ByHash(named) => named,
            Sent::Whole(order) => panic!("whole, not by its hash: {}", order.id),
        }
    }
}

/// The next turn, and the list of tools sent before it if one was, that
/// list answered as `answer` says. Frames that ask for something else are
/// answered as done; a list sent to be named by its hash is kept.
async fn next_turn(node: &mut StandIn, answer: Answer) -> Option<Sent> {
    let mut tools = None;
    loop {
        let frame = node.next(Duration::from_secs(30)).await.unwrap_or_else(|why| panic!("waiting for a turn: {why}"));
        let (id, hash) = match frame {
            HubFrame::CreateThread(create) => {
                node.applied(&create.id).await;
                continue;
            }
            HubFrame::Settings(settings) => {
                node.applied(&settings.id).await;
                continue;
            }
            HubFrame::Tools(order) => {
                let id = order.id.clone();
                tools = Some(Sent::Whole(order));
                (id, None)
            }
            HubFrame::ToolsRef(named) => {
                let (id, hash) = (named.id.clone(), named.hash.clone());
                tools = Some(Sent::ByHash(named));
                (id, Some(hash))
            }
            HubFrame::StartTurn(turn) => {
                node.applied(&turn.id).await;
                return tools;
            }
            _ => continue,
        };
        let error = match answer {
            Answer::Take => None,
            Answer::Refuse => Some("the node could not keep the list".to_owned()),
            Answer::Missing => Some(format!("{TOOL_CATALOG_MISSING}{}", hash.expect("only a list named by its hash can be missing"))),
        };
        node.send(&NodeFrame::Applied(Applied { id, ok: error.is_none(), error, stopped: false, rotated: false })).await;
    }
}

/// Ends the turn a node holds, at these pieces.
async fn end_turn(node: &mut StandIn, client: &mut Client, thread: &str, from: u64) {
    let id = thread_id(thread);
    node.send(&NodeFrame::Entry(mark_piece(&id, from, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(&id, from + 1, ended(TurnOutcome::Completed)))).await;
    client.at_rest(thread, from - 1, QUICK);
}

/// The name in a tools order's id: all of it after the thread.
fn name_in(id: &str) -> String {
    id.splitn(3, ':').nth(2).expect("a tools order's id names its list").to_owned()
}

/// The digest a list's name is for: all of it before the generation.
fn digest_in(name: &str) -> &str {
    name.split('.').next().unwrap_or_default()
}

/// Waits until the hub has dealt with everything it heard before now:
/// the node's answers among it.
fn settle(client: &mut Client) {
    client.get("settle", json!({}));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_list_the_node_did_not_take_goes_again_under_a_new_name() {
    let scratch = Scratch::new("tools-not-taken");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Mail", "harness": "a-harness" }));

    // The first list: the node does not take it.
    client.done("thread.send", json!({ "thread": thread, "text": "Any mail?" }));
    let first = next_turn(&mut node, Answer::Refuse).await.expect("a new thread is sent its tools").whole();
    let first_name = name_in(&first.id);
    end_turn(&mut node, &mut client, &thread, 1).await;
    settle(&mut client);
    let (_, held) = client.thread(&thread);
    assert_ne!(held["tools"], json!(first_name), "a failed name is never what the node holds: {held}");

    // The same list, the next turn: sent again, under a new name and id,
    // not as the failed order the node would answer from its note. The
    // node does not take this one either.
    client.done("thread.send", json!({ "thread": thread, "text": "And now?" }));
    let second = next_turn(&mut node, Answer::Refuse).await.expect("a list not taken is sent again").whole();
    let second_name = name_in(&second.id);
    assert_ne!(second.id, first.id, "never the failed order's id");
    assert_eq!(digest_in(&second_name), digest_in(&first_name), "the same list");
    assert_eq!(serde_json::to_value(&second.tools).unwrap(), serde_json::to_value(&first.tools).unwrap(), "the same tools");
    end_turn(&mut node, &mut client, &thread, 3).await;
    settle(&mut client);
    // Neither failed name is the list's name: it has none until it is
    // ordered again.
    let (_, held) = client.thread(&thread);
    assert!(held["tools"] != json!(first_name) && held["tools"] != json!(second_name), "{held}");
    assert_eq!(client.get("tools", json!({ "thread": thread }))["list"], json!(digest_in(&first_name)), "the bare digest, no failed name");

    // Once more: a third name, and the node takes it.
    client.done("thread.send", json!({ "thread": thread, "text": "Again?" }));
    let third = next_turn(&mut node, Answer::Take).await.expect("sent again after a second failure").whole();
    let third_name = name_in(&third.id);
    assert!(third.id != first.id && third.id != second.id, "{}", third.id);
    assert_eq!(digest_in(&third_name), digest_in(&first_name));
    end_turn(&mut node, &mut client, &thread, 5).await;
    settle(&mut client);
    let (_, held) = client.thread(&thread);
    assert_eq!(held["tools"], json!(third_name), "taken: the node holds it under its new name");
    assert_eq!(client.get("tools", json!({ "thread": thread }))["list"], json!(third_name));

    // Taken, it is not sent again.
    client.done("thread.send", json!({ "thread": thread, "text": "Once more" }));
    assert!(next_turn(&mut node, Answer::Take).await.is_none(), "the node has the list as it is");
    end_turn(&mut node, &mut client, &thread, 7).await;
    node.close().await;
}

/// As a node of this build is sent them: by the hash of a list sent before.
/// Refused for a reason of its own, the list goes again by its hash under a
/// new id. Refused as a list the node does not hold, it goes again whole,
/// under a new id too. Either way, once taken it is held under that name
/// and not sent again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_list_by_its_hash_the_node_did_not_take_goes_again_under_a_new_name() {
    let scratch = Scratch::new("tools-ref-not-taken");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let mut node = match StandIn::hello_full(&hub.address(), &node_id, &key, None, false, &[TOOL_CATALOG_FEATURE]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };

    // Refused for a reason of the node's own: by its hash again, under a
    // new id, and held once taken.
    let mail = client.created("thread.create", json!({ "title": "Mail", "harness": "a-harness" }));
    client.done("thread.send", json!({ "thread": mail, "text": "Any mail?" }));
    let refused = next_turn(&mut node, Answer::Refuse).await.expect("a new thread is sent its tools").by_hash();
    end_turn(&mut node, &mut client, &mail, 1).await;
    settle(&mut client);
    client.done("thread.send", json!({ "thread": mail, "text": "And now?" }));
    let again = next_turn(&mut node, Answer::Take).await.expect("a list not taken is sent again").by_hash();
    let name = name_in(&again.id);
    assert_ne!(again.id, refused.id, "never the refused order's id");
    assert_eq!(again.hash, refused.hash, "the same list");
    assert_eq!(digest_in(&name), digest_in(&name_in(&refused.id)));
    end_turn(&mut node, &mut client, &mail, 3).await;
    settle(&mut client);
    let (_, held) = client.thread(&mail);
    assert_eq!(held["tools"], json!(name), "taken: held under its new name");
    assert_eq!(client.get("tools", json!({ "thread": mail }))["list"], json!(name));
    client.done("thread.send", json!({ "thread": mail, "text": "Once more" }));
    assert!(next_turn(&mut node, Answer::Take).await.is_none(), "the node has the list as it is");
    end_turn(&mut node, &mut client, &mail, 5).await;

    // The node says it does not hold the list named: the list goes whole,
    // under a new id, and is held once taken.
    let press = client.created("thread.create", json!({ "title": "Press", "harness": "a-harness" }));
    client.done("thread.send", json!({ "thread": press, "text": "Any news?" }));
    let missing = next_turn(&mut node, Answer::Missing).await.expect("a new thread is sent its tools").by_hash();
    end_turn(&mut node, &mut client, &press, 1).await;
    settle(&mut client);
    let (_, held) = client.thread(&press);
    assert_ne!(held["tools"], json!(name_in(&missing.id)), "a list the node lacks is never what it holds: {held}");
    client.done("thread.send", json!({ "thread": press, "text": "And now?" }));
    let whole = next_turn(&mut node, Answer::Take).await.expect("a list the node lacks is sent again").whole();
    let name = name_in(&whole.id);
    assert_ne!(whole.id, missing.id, "under a new id");
    assert_eq!(tool_catalog_hash(&whole.tools), missing.hash, "the list it lacked, whole");
    assert_eq!(digest_in(&name), digest_in(&name_in(&missing.id)));
    end_turn(&mut node, &mut client, &press, 3).await;
    settle(&mut client);
    let (_, held) = client.thread(&press);
    assert_eq!(held["tools"], json!(name), "taken: held under its new name");
    assert_eq!(client.get("tools", json!({ "thread": press }))["list"], json!(name));
    client.done("thread.send", json!({ "thread": press, "text": "Once more" }));
    assert!(next_turn(&mut node, Answer::Take).await.is_none(), "the node has the list as it is");
    end_turn(&mut node, &mut client, &press, 5).await;
    node.close().await;
}
