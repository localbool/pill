//! A ring of waits is refused, for a thread, only over the work that thread
//! sees. Making an item wait on another (`item.wait`, `wait.add`) and
//! setting a hold one item releases (`hold.set`) are refused when the
//! other already waits on the first, directly or through others; for a
//! thread that walk goes only through the items and holds it sees, so the
//! refusal never tells it of work behind a sealed compartment's wall or in
//! one of the assistant's conversations held from it:
//!
//! - an open item waiting, through a sealed one (`open <- sealed <- open`),
//!   on another is no ring to the open thread: it makes the first wait on
//!   the last, by any of the three commands, as if the sealed item were not
//!   there;
//! - so too through a hold across the wall (one parking a sealed item and
//!   the open one, or one parking only the sealed one), and through an
//!   item the owner's assistant owes;
//! - the ring then made across the wall leaves the record's counts whole
//!   and settled, and breaks cleanly when one side closes;
//! - what the thread sees whole is still refused: a direct wait, a chain,
//!   a hold it sees, an item on itself, and a diamond with a hidden side
//!   and a seen one;
//! - the member, who sees every wall, is still refused the ring across it.
//!
//! `itm_01M9SKGAS3TG08VQC3SA0JAWSF` (`#11762` Note 3).
//!
//! Run with `cargo test -p pill-record --test board sealed_would_ring_oracle::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;
use serde_json::{json, Value};

const SENDBLUE: &str = "dev.pill.sendblue";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

/// An item the member files where `args` says.
fn member_item(w: &mut World, args: Value) -> ItemId {
    w.file(w.member(), serde_json::from_value::<ItemFile>(args).unwrap()).0
}

/// `waiter` waits on `on`, as the member sets it.
fn waits(w: &mut World, waiter: &ItemId, on: &ItemId) {
    w.ok(w.member(), command("wait.add", json!({ "waiter": { "kind": "item", "item": waiter }, "on": { "kind": "item", "item": on } })));
}

/// A hold the member sets on `items`, released by `releasing` closing.
fn hold(w: &mut World, releasing: &ItemId, items: &[&ItemId]) -> HoldId {
    made(&w.ok(w.member(), command("hold.set", json!({ "reason": "Waiting on the printer", "releases": { "kind": "item", "item": releasing }, "items": items }))))
}

/// The member's iMessage line with his assistant on it: his assistant
/// thread, outside every project.
fn owners_assistant(w: &mut World) -> ThreadId {
    w.hub(Command::HubPluginBuiltIn(PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: "sha256:1".into(),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions::default(),
        offers: PluginOffers { audience: Audience::Groups, addresses: vec!["phone".into()], voices: false, ..Default::default() },
    }))
    .unwrap();
    let line = ChannelAdd {
        name: "imessage".into(),
        plugin: Some(SENDBLUE.into()),
        assistant: true,
        member_address: Some(ChannelAddress { kind: "phone".into(), address: "+15550100".into() }),
        ..ChannelAdd::default()
    };
    w.ok(w.member(), Command::ChannelAdd(line));
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant thread")
}

/// Each way a caller makes `item` wait on `on` or sets a hold on `item`
/// that `on` releases: each is refused for the same ring.
#[derive(Clone, Copy, Debug)]
enum Way {
    ItemWait,
    WaitAdd,
    HoldSet,
}

const WAYS: [Way; 3] = [Way::ItemWait, Way::WaitAdd, Way::HoldSet];

impl Way {
    fn command(self, item: &ItemId, on: &ItemId) -> Command {
        match self {
            Way::ItemWait => command("item.wait", json!({ "item": item, "on": [{ "on": { "kind": "item", "item": on } }] })),
            Way::WaitAdd => command("wait.add", json!({ "waiter": { "kind": "item", "item": item }, "on": { "kind": "item", "item": on } })),
            Way::HoldSet => command("hold.set", json!({ "reason": "Waiting on the proofs", "releases": { "kind": "item", "item": on }, "items": [item] })),
        }
    }

    /// The words the record refuses a ring with, this way.
    fn ring_said(self) -> &'static str {
        match self {
            Way::ItemWait | Way::WaitAdd => "already waits on this item",
            Way::HoldSet => "the hold would never release",
        }
    }
}

struct Walls {
    launch: ProjectId,
    vault: ProjectId,
    worker: ThreadId,
    assistant: ThreadId,
}

fn walls(w: &mut World) -> Walls {
    let launch = w.project("Spring launch");
    let vault = w.project("Client books");
    let compartment: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "Client", "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", json!({ "project": vault, "compartment": compartment })));
    let worker = w.thread(Some(&launch), "Print the posters");
    let assistant = owners_assistant(w);
    Walls { launch, vault, worker, assistant }
}

fn open(w: &mut World, walls: &Walls, title: &str) -> ItemId {
    member_item(w, json!({ "project": walls.launch, "title": title }))
}

fn sealed(w: &mut World, walls: &Walls, title: &str) -> ItemId {
    member_item(w, json!({ "project": walls.vault, "title": title }))
}

/// How a chain from `first` to `last` runs through work the open thread
/// does not see.
#[derive(Clone, Copy, Debug)]
enum Bridge {
    /// A sealed item waits on `first`; `last` waits on it.
    Sealed,
    /// A hold `first` releases parks a sealed item and `last`.
    MixedHold,
    /// A hold `first` releases parks a sealed item; `last` waits on it.
    SealedHold,
    /// An item the owner's assistant owes waits on `first`; `last` waits on it.
    Assistant,
}

const BRIDGES: [Bridge; 4] = [Bridge::Sealed, Bridge::MixedHold, Bridge::SealedHold, Bridge::Assistant];

/// What a bridge is made of: the two open items, `last` already waiting
/// on `first` through it, the hidden item it runs through, and its hold
/// when it has one.
struct Bridged {
    first: ItemId,
    last: ItemId,
    hidden: ItemId,
    hold: Option<HoldId>,
}

/// Two open items, `last` already waiting on `first` through `bridge`.
fn bridged(w: &mut World, walls: &Walls, bridge: Bridge) -> (ItemId, ItemId) {
    let made = bridge_of(w, walls, bridge);
    (made.first, made.last)
}

fn bridge_of(w: &mut World, walls: &Walls, bridge: Bridge) -> Bridged {
    let first = open(w, walls, "Print the brochure proofs");
    let last = open(w, walls, "Ship the brochure boxes");
    let (hidden, hold_id) = match bridge {
        Bridge::Sealed => {
            let hidden = sealed(w, walls, "Check the client trademark");
            waits(w, &hidden, &first);
            waits(w, &last, &hidden);
            (hidden, None)
        }
        Bridge::MixedHold => {
            let hidden = sealed(w, walls, "Review the indemnity clause");
            let held = hold(w, &first, &[&hidden, &last]);
            (hidden, Some(held))
        }
        Bridge::SealedHold => {
            let hidden = sealed(w, walls, "Sign the retainer letter");
            let held = hold(w, &first, &[&hidden]);
            waits(w, &last, &hidden);
            (hidden, Some(held))
        }
        Bridge::Assistant => {
            let hidden = member_item(w, json!({ "thread": walls.assistant, "title": "Book the private dinner" }));
            waits(w, &hidden, &first);
            waits(w, &last, &hidden);
            (hidden, None)
        }
    };
    // The premise: the record has `last` behind `first`.
    let behind = w.store.behind(&first).unwrap();
    assert!(behind.items.contains(&last), "{bridge:?}: the record has the last behind the first: {behind:?}");
    Bridged { first, last, hidden, hold: hold_id }
}

/// Every owed item's kept `behind` is what the record counts afresh.
fn counts_settled(w: &World, items: &[&ItemId], at: &str) {
    for id in items {
        let item = w.item(id);
        let counted = if item.state.owed() { w.store.behind(id).unwrap().count } else { 0 };
        assert_eq!(item.behind, counted, "{at}: {id} keeps the count the record counts");
    }
}

#[test]
fn a_ring_through_hidden_work_is_no_ring_to_the_open_thread() {
    for bridge in BRIDGES {
        for way in WAYS {
            let mut w = World::new();
            let walls = walls(&mut w);
            let (first, last) = bridged(&mut w, &walls, bridge);
            let applied = w.send(World::agent(&walls.worker), way.command(&first, &last));
            assert!(applied.is_ok(), "{bridge:?} / {way:?}: the open thread is told of the hidden chain: {applied:?}");
        }
    }
}

/// The open thread closing a ring it cannot see, through any bridge and
/// by any of the three ways: every count the record keeps is what it
/// counts afresh (each walk of the ring ends), once the ring is made, as
/// each of its items is closed in turn (from each side first), and once
/// every hold in it is released.
#[test]
fn a_ring_made_across_the_wall_keeps_the_counts_settled() {
    for bridge in BRIDGES {
        for way in WAYS {
            // Each of the three closed first, then the rest in turn.
            for start in 0..3 {
                let mut w = World::new();
                let walls = walls(&mut w);
                let made = bridge_of(&mut w, &walls, bridge);
                let at = format!("{bridge:?} / {way:?} / closing from {start}");
                let applied = w.send(World::agent(&walls.worker), way.command(&made.first, &made.last));
                assert!(applied.is_ok(), "{at}: the open thread closes the ring it cannot see: {applied:?}");
                let all = [&made.first, &made.last, &made.hidden];
                counts_settled(&w, &all, &format!("{at}: the ring made"));
                // The two open ends wait behind each other, and the walk ends.
                for id in [&made.first, &made.last] {
                    assert!(w.store.behind(id).unwrap().count >= 1, "{at}: {id} has the ring behind it");
                }
                for step in 0..3 {
                    let id = all[(start + step) % 3];
                    w.close(id, "Done.");
                    counts_settled(&w, &all, &format!("{at}: {id} closed"));
                    assert_eq!(w.item(id).behind, 0, "{at}: a closed item counts nothing");
                }
            }
            // Every hold in the ring released, nothing closed.
            let mut w = World::new();
            let walls = walls(&mut w);
            let made = bridge_of(&mut w, &walls, bridge);
            let applied = w.send(World::agent(&walls.worker), way.command(&made.first, &made.last));
            let at = format!("{bridge:?} / {way:?} / holds released");
            let ring_hold: Option<HoldId> = match (&applied, way) {
                (Ok(applied), Way::HoldSet) => Some(made_of(applied)),
                (Ok(_), _) => None,
                (Err(why), _) => panic!("{at}: {why:?}"),
            };
            let holds: Vec<HoldId> = made.hold.into_iter().chain(ring_hold).collect();
            let all = [&made.first, &made.last, &made.hidden];
            for held in &holds {
                w.ok(w.member(), command("hold.release", json!({ "hold": held })));
                counts_settled(&w, &all, &format!("{at}: {held} released"));
            }
        }
    }
}

fn made_of(applied: &Applied) -> HoldId {
    made(applied)
}

#[test]
fn a_ring_the_open_thread_sees_is_still_refused() {
    // Each case: two open items, `last` waiting on `first` through work
    // the open thread sees whole.
    type Case = fn(&mut World, &Walls) -> (ItemId, ItemId);
    let cases: [(&str, Case); 5] = [
        ("direct", |w, walls| {
            let first = open(w, walls, "Draft the press release");
            let last = open(w, walls, "Send the press release");
            waits(w, &last, &first);
            (first, last)
        }),
        ("chain", |w, walls| {
            let first = open(w, walls, "Draft the press release");
            let mid = open(w, walls, "Edit the press release");
            let last = open(w, walls, "Send the press release");
            waits(w, &mid, &first);
            waits(w, &last, &mid);
            (first, last)
        }),
        ("seen hold", |w, walls| {
            let first = open(w, walls, "Rent the venue hall");
            let last = open(w, walls, "Seat the venue guests");
            hold(w, &first, &[&last]);
            (first, last)
        }),
        ("itself", |w, walls| {
            let first = open(w, walls, "Pick the launch date");
            (first.clone(), first)
        }),
        ("diamond with a hidden side", |w, walls| {
            let first = open(w, walls, "Pick the launch date");
            let hidden = sealed(w, walls, "Clear the client embargo");
            let seen = open(w, walls, "Invite the journalists");
            let last = open(w, walls, "Run the launch evening");
            waits(w, &hidden, &first);
            waits(w, &seen, &first);
            waits(w, &last, &hidden);
            waits(w, &last, &seen);
            (first, last)
        }),
    ];
    for (name, case) in cases {
        for way in WAYS {
            let mut w = World::new();
            let walls = walls(&mut w);
            let (first, last) = case(&mut w, &walls);
            let refused = w.refused(World::agent(&walls.worker), way.command(&first, &last));
            assert!(refused.to_string().contains(way.ring_said()), "{name} / {way:?}: refused for the ring: {refused}");
        }
    }
}

#[test]
fn the_member_is_still_refused_a_ring_across_the_wall() {
    for bridge in BRIDGES {
        for way in WAYS {
            let mut w = World::new();
            let walls = walls(&mut w);
            let (first, last) = bridged(&mut w, &walls, bridge);
            let refused = w.refused(w.member(), way.command(&first, &last));
            assert!(refused.to_string().contains(way.ring_said()), "{bridge:?} / {way:?}: the member is refused the ring: {refused}");
        }
    }
}
