//! `item.hold` hands an item on and clears its claim in one step, so an
//! `item.release` after it finds nothing to give up: it is refused with a
//! word that says the hold already did it. `item.release` on a claim gives
//! up the claim and keeps the holder, as its description says. When the
//! hand-on goes to a role with room, the hub starts a thread on it at once
//! (auto-dispatch), so a late `item.release` finds that thread's claim: it is
//! refused as not allowed, with the same word, and the claim stays.
//!
//! Run with `cargo test -p pill-record --test claims hold_then_release::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn claim(item: &ItemId) -> Command {
    Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: HOUR })
}

fn release(item: &ItemId) -> Command {
    Command::ItemRelease(ItemRelease { item: item.clone(), note: Some("handed on".into()) })
}

/// A project with a thread and an open item any agent may pick up.
fn setup(w: &mut World) -> (ItemId, ThreadId) {
    let launch = w.project("Spring launch");
    let kit = w.outcome(&launch, "Press kit");
    let writer = w.thread(Some(&launch), "Writer");
    let mut text = item_under(&kit, "Write the release text");
    text.holder = Some(Holder::Agent { role: None });
    let (text, _) = w.file(w.member(), text);
    (text, writer)
}

#[test]
fn holding_clears_the_claim_and_a_release_after_it_says_so() {
    let mut w = World::new();
    let (text, writer) = setup(&mut w);
    w.ok(World::agent(&writer), claim(&text));
    let epoch = w.item(&text).claim.expect("claimed").epoch;

    let reviewer = Holder::Outside { who: "Reviewer".into() };
    w.ok(
        World::agent(&writer),
        Command::ItemHold(ItemHold {
            retention_sources: Default::default(),
            clear_target: false,
            target: None,
            item: text.clone(),
            holder: reviewer.clone(),
            note: Some("over to review".into()),
            epoch: Some(epoch),
            auto_dispatch: None,
            handoff: None,
            handoff_post: None,
        }),
    );
    let held = w.item(&text);
    assert!(held.claim.is_none(), "item.hold clears the claim: {:?}", held.claim);
    assert_eq!(held.holder, reviewer);

    let refused = w.refused(World::agent(&writer), release(&text));
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    assert_eq!(
        refused.to_string(),
        "the item is not claimed; `item_hold` already clears any claim, so no `item_release` is needed after it"
    );
    // The refusal changed nothing.
    assert_eq!(w.item(&text).holder, reviewer);
}

#[test]
fn releasing_a_claim_keeps_the_holder() {
    let mut w = World::new();
    let (text, writer) = setup(&mut w);
    w.ok(World::agent(&writer), claim(&text));

    w.ok(World::agent(&writer), release(&text));
    let released = w.item(&text);
    assert!(released.claim.is_none(), "{:?}", released.claim);
    assert_eq!(released.holder, Holder::Agent { role: None });
}

#[test]
fn a_release_after_a_hand_on_the_hub_already_started_says_so() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.outcome(&launch, "Press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let scope = Scope::Project { project: launch.clone() };
    let reviewer = w.role("Reviewer", |r| r.scope = scope);

    // Held for the workhorse: the hub starts a worker on it at once.
    let mut text = item_under(&kit, "Write the release text");
    text.holder = Some(Holder::Agent { role: Some(workhorse.clone()) });
    let (text, _) = w.file(w.member(), text);
    let worker = w.item(&text).claim.expect("the hub started a worker").thread;

    // The worker hands it to review; the reviewer role has room, so the
    // hub starts a reviewer on it in the same step.
    let handed = w.ok(
        World::agent(&worker),
        Command::ItemHold(ItemHold {
            retention_sources: Default::default(),
            clear_target: false,
            target: None,
            item: text.clone(),
            holder: Holder::Agent { role: Some(reviewer.clone()) },
            note: Some("over to review".into()),
            epoch: None,
            auto_dispatch: None,
            handoff: None,
            handoff_post: None,
        }),
    );
    let started = events_of(&handed.events, EventKind::ItemDispatched);
    assert_eq!(started.len(), 1, "{:?}", handed.events.iter().map(|e| e.kind).collect::<Vec<_>>());
    let claim = w.item(&text).claim.expect("the reviewer's claim");
    assert_ne!(claim.thread, worker);

    // The worker's late release is refused, says why, and changes nothing.
    let refused = w.refused(World::agent(&worker), release(&text));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    assert_eq!(
        refused.to_string(),
        "not allowed: only the thread that holds a claim, or a member, releases it; if you handed it on with `item_hold`, that already cleared your claim"
    );
    let after = w.item(&text);
    assert_eq!(after.claim, Some(claim));
    assert_eq!(after.holder, Holder::Agent { role: Some(reviewer) });
}

#[test]
fn a_release_on_a_closed_item_says_it_is_closed() {
    let mut w = World::new();
    let (text, writer) = setup(&mut w);
    w.ok(World::agent(&writer), claim(&text));
    w.ok(
        World::agent(&writer),
        Command::ItemClose(ItemClose { retention_sources: Default::default(), item: text.clone(), proof: ProofOf::Manual { note: "sent".into() }, version: None, epoch: None, result: None, tags: Vec::new() }),
    );

    let refused = w.refused(World::agent(&writer), release(&text));
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    assert_eq!(refused.to_string(), "the item is closed");
}
