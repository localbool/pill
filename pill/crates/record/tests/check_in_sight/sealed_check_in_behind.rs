//! A project's check-in digest counts, for each ready item, only the items
//! waiting behind it that the project's own work sees (`ready[].behind`,
//! and the `; N behind` it renders): never a waiter behind a sealed
//! compartment's wall, nor one of the assistant's conversations held from
//! work, nor anything parked by a hold the project's work does not see
//! whole, nor anything reached only through such a hidden item. Read for a
//! caller, only the waiters whose owing thread the caller sees too. The
//! record keeps the member's whole count (`Item.behind`) as it was.
//!
//! `itm_01M9P0HD969C6XTYAPKPYSNQVF` (`#9347` Note 2).
//!
//! Run with `cargo test -p pill-record --test check_in_sight sealed_check_in_behind::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const SENDBLUE: &str = "dev.pill.sendblue";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn filing(args: Value) -> ItemFile {
    serde_json::from_value(args).unwrap()
}

/// A ready item of the project, left for Hive to place.
fn ready_item(w: &mut World, hive: &ThreadId, outcome: &OutcomeId, role: &RoleId, title: &str) -> ItemId {
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Agent { role: Some(role.clone()) });
    file.auto_dispatch = Some(false);
    w.file(World::agent(hive), file).0
}

/// An item the member files where `args` says.
fn member_item(w: &mut World, args: Value) -> ItemId {
    w.file(w.member(), filing(args)).0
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

/// What the rendered digest says of a ready `item`: the words in brackets
/// after its id, up to the bracket that closes them.
fn line_of<'a>(text: &'a str, item: &ItemId) -> &'a str {
    let named = format!("`{item}` (");
    let at = text.find(&named).unwrap_or_else(|| panic!("the digest names no {item}: {text}")) + named.len();
    let said = &text[at..];
    &said[..said.find(')').unwrap_or_else(|| panic!("the words on {item} are closed: {text}"))]
}

#[test]
fn the_digest_counts_only_the_waiters_the_projects_work_sees() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let hive = w.hive(&launch);
    let vault = w.project("Client books");
    let compartment: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "Client", "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", json!({ "project": vault, "compartment": compartment })));
    let worker = w.thread(Some(&launch), "Print the posters");
    let assistant = owners_assistant(&mut w);

    let open = |w: &mut World, title: &str| member_item(w, json!({ "project": launch, "title": title }));
    let sealed = |w: &mut World, title: &str| member_item(w, json!({ "project": vault, "title": title }));

    // A sealed item waits on a ready one.
    let direct = ready_item(&mut w, &hive, &outcome, &workhorse, "Order the paper stock");
    let direct_sealed = sealed(&mut w, "Audit the client ledger");
    waits(&mut w, &direct_sealed, &direct);

    // A hold across the wall, released by a ready item, parking a sealed
    // item and an open one.
    let mixed = ready_item(&mut w, &hive, &outcome, &workhorse, "Choose the poster ink");
    let mixed_sealed = sealed(&mut w, "Review the indemnity clause");
    let mixed_open = open(&mut w, "Proof the poster colours");
    hold(&mut w, &mixed, &[&mixed_sealed, &mixed_open]);

    // A chain through a hidden item: open <- sealed <- open.
    let bridge = ready_item(&mut w, &hive, &outcome, &workhorse, "Print the brochure proofs");
    let bridge_sealed = sealed(&mut w, "Check the client trademark");
    let bridge_open = open(&mut w, "Ship the brochure boxes");
    waits(&mut w, &bridge_sealed, &bridge);
    waits(&mut w, &bridge_open, &bridge_sealed);

    // An item the owner's assistant owes waits on a ready one.
    let errand = ready_item(&mut w, &hive, &outcome, &workhorse, "Confirm the courier slot");
    let errand_waiter = member_item(&mut w, json!({ "thread": assistant, "title": "Book the private dinner" }));
    waits(&mut w, &errand_waiter, &errand);

    // One open waiter and one sealed: one counted.
    let partial = ready_item(&mut w, &hive, &outcome, &workhorse, "Laminate the posters");
    let partial_open = open(&mut w, "Hang the posters");
    let partial_sealed = sealed(&mut w, "Countersign the client deed");
    waits(&mut w, &partial_open, &partial);
    waits(&mut w, &partial_sealed, &partial);

    // The project's own: a chain, a hold it sees whole, a diamond, and a
    // waiter a worker owes.
    let chain = ready_item(&mut w, &hive, &outcome, &workhorse, "Draft the press release");
    let chain_mid = open(&mut w, "Edit the press release");
    let chain_end = open(&mut w, "Send the press release");
    waits(&mut w, &chain_mid, &chain);
    waits(&mut w, &chain_end, &chain_mid);
    let held_by = ready_item(&mut w, &hive, &outcome, &workhorse, "Rent the venue hall");
    let held_open = open(&mut w, "Seat the venue guests");
    hold(&mut w, &held_by, &[&held_open]);
    let diamond = ready_item(&mut w, &hive, &outcome, &workhorse, "Pick the launch date");
    let left = open(&mut w, "Invite the journalists");
    let right = open(&mut w, "Order the catering");
    let end = open(&mut w, "Run the launch evening");
    waits(&mut w, &left, &diamond);
    waits(&mut w, &right, &diamond);
    waits(&mut w, &end, &left);
    waits(&mut w, &end, &right);
    let owed = ready_item(&mut w, &hive, &outcome, &workhorse, "Frame the posters");
    let owed_waiter = member_item(&mut w, json!({ "project": launch, "thread": worker, "title": "Deliver the framed posters" }));
    waits(&mut w, &owed_waiter, &owed);

    // The record keeps the member's whole count.
    let kept = [(&direct, 1), (&mixed, 2), (&bridge, 2), (&errand, 1), (&partial, 2), (&chain, 2), (&held_by, 1), (&diamond, 3), (&owed, 1)];
    for (item, count) in kept {
        assert_eq!(w.item(item).behind, count, "the record keeps {item}'s whole count");
    }

    let seen = [(&direct, 0), (&mixed, 0), (&bridge, 0), (&errand, 0), (&partial, 1), (&chain, 2), (&held_by, 1), (&diamond, 3), (&owed, 1)];
    let (digest, text) = w.store.check_in_digest(&launch, w.now, None, Some(&pill_record::ReadGate::open())).unwrap();
    for (item, count) in seen {
        let row = digest.ready.iter().find(|r| &r.item == item).unwrap_or_else(|| panic!("{item} is ready: {text}"));
        assert_eq!(row.behind, count, "the digest counts {item} by the project's work: {text}");
        let line = line_of(&text, item);
        if count == 0 {
            assert!(!line.contains("behind"), "the digest names no count for {item}: {line}");
        } else {
            assert!(line.contains(&format!("; {count} behind")), "the digest says {count} behind {item}: {line}");
        }
    }
    for hidden in [&direct_sealed, &mixed_sealed, &bridge_sealed, &errand_waiter, &partial_sealed] {
        assert!(!text.contains(hidden.as_str()), "the digest names {hidden}: {text}");
    }

    // Read for a caller that does not see the worker: its waiter is not
    // counted; the rest as before.
    let hidden: &dyn Fn(&ThreadId) -> bool = &|thread: &ThreadId| thread != &worker;
    let (read, text) = w.store.check_in_digest(&launch, w.now, Some(hidden), Some(&pill_record::ReadGate::open())).unwrap();
    let count = |item: &ItemId| read.ready.iter().find(|r| &r.item == item).unwrap_or_else(|| panic!("{item} is ready: {text}")).behind;
    assert_eq!(count(&owed), 0, "{text}");
    assert!(!line_of(&text, &owed).contains("behind"), "{text}");
    assert_eq!((count(&chain), count(&diamond), count(&partial), count(&direct)), (2, 3, 1, 0), "{text}");
}
