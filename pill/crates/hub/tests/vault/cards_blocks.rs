//! Cards an agent composes of blocks (`pill_hub::cards::blocks`, Cards v2
//! wave V2) through a running hub: offered, in `card_create`'s schema and as
//! a card is made, only where the hub says `feat:cards_ux_v2`; refused in one
//! line naming the block and the field where the app would not draw one
//! whole; and kept in Pill by every way there is to a public link, with
//! nobody asked and no answer used up, while the six first templates are
//! shared as ever.
//!
//! What each block takes is held by the shared cases (`cards::blocks::tests`);
//! a send on a line, by `channel_cards`.
//!
//! Run with `cargo test -p pill-hub --test vault cards_blocks::`.

use std::sync::Arc;

use pill_hub::cards::app::KIT;
use pill_hub::cards::blocks::{NOT_OFFERED, STAYS, STAYS_FOR_MEMBER};
use pill_hub::cards::KIT_NOT_OFFERED;
use pill_hub::config::ToolSurfaces;
use pill_hub::ManualClock;
use pill_proto::*;
use serde_json::{json, Value};

use crate::cards_tools::{answer, app_read, asked, blanket, call, kept_card, members_turn, merge, project, rand_id, spent, start_with, stat, thread, told_by_hub, Started, T0};

async fn start(name: &str, features: &str) -> Started {
    start_with(name, Arc::new(ManualClock::at(T0)), |config| {
        config.features_override = Some(features.into());
        config.tool_surface = ToolSurfaces::parse("full").unwrap();
    })
    .await
}

const ON: &str = "pill_link_cards,cards_ux_v2";

fn lunch() -> Value {
    json!({ "title": "Lunch", "template": "blocks", "data": { "blocks": [
        { "type": "choice", "options": [{ "id": "a", "label": "Zuma", "votes": 4 }, { "id": "b", "label": "Bait Maryam" }] },
        { "type": "text", "text": "Closes Wednesday" },
    ] } })
}

fn public(card: Value) -> Value {
    merge(card, json!({ "visibility": "public_link" }))
}

async fn open_asks(s: &Started) -> usize {
    s.hub.record.read(|store| store.open_asks()).await.unwrap().len()
}

/// The schema a thread is listed for `card_create`, as text.
async fn listed(s: &Started, thread: &ThreadId) -> String {
    let (_, list) = s.hub.tools.list_for(thread).await;
    serde_json::to_string(&list.into_iter().find(|tool| tool.name == "card_create").expect("listed").input).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn blocks_are_offered_only_where_the_hub_says_the_second_design() {
    // Off, though everything of Redpill's is on: it is hidden still.
    for (name, features, on) in [("told", ON, true), ("cards-alone", "pill_link_cards", false), ("redpill", "redpill", false)] {
        let s = start(&format!("blocks-gate-{name}"), features).await;
        let said = s.hub.config.resolve_advertised_features().tokens.contains(&"feat:cards_ux_v2".to_owned());
        assert_eq!(said, on, "{name}: the welcome and the tool are one answer");
        let atlas = project(&s, "Atlas").await;
        let worker = thread(&s, Some(&atlas), "Worker").await;
        let schema = listed(&s, &worker).await;
        for word in ["blocks", "metrics", "\"examples\"", "goal", "\"kit\"", "<pill-chart>"] {
            assert_eq!(schema.contains(word), on, "{name}: `{word}` in {schema}");
        }
        let made = s.hub.tools.call_as_thread(&worker, &format!("made-{}", rand_id()), "card_create", lunch()).await;
        // One it does not know is answered with those it offers, no other.
        let unknown = call(&s, &worker, "card_create", json!({ "title": "Weight", "template": "gauge", "data": {} })).await.unwrap_err();
        assert!(unknown.contains("`breakdown`") && unknown.contains("`blocks`") == on, "{name}: {unknown}");
        // A stat's newer fields are read only where something draws them.
        let odd = call(&s, &worker, "card_create", json!({ "title": "Weight", "template": "stat", "data": { "value": 81.4, "good": "lower" } })).await;
        if on {
            assert!(made.1.is_none() && made.0.contains("[[pill:card:crd_"), "{name}: {made:?}");
            assert!(odd.unwrap_err().contains("`good` must be one of up, down, none"));
        } else {
            assert!(made.0.is_empty() && made.1.as_deref() == Some(NOT_OFFERED), "{name}: {made:?}");
            assert_eq!(odd.unwrap()["card"]["subkind"], "stat", "{name}: as it ever was");
        }
    }
}

/// Made, read by the app and changed, whole each time or not at all.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_card_of_blocks_is_made_read_and_changed_whole() {
    let s = start("blocks-made", ON).await;
    let member = Actor::Member { member: s.owner.clone() };
    let atlas = project(&s, "Atlas").await;
    let worker = thread(&s, Some(&atlas), "Worker").await;
    let made = call(&s, &worker, "card_create", lunch()).await.unwrap();
    let id = made["card"]["id"].as_str().unwrap().to_owned();
    assert_eq!((made["card"]["subkind"].as_str(), made["card"]["visibility"].as_str()), (Some("blocks"), Some("in_app_only")), "{made}");
    assert_eq!(made["bubble"]["caption"], "Lunch");
    // Placed in a reply; a channel would refuse it, so none is named.
    let show = format!("To show it, write [[pill:card:{id}]] on a line of its own in your reply.");
    assert_eq!(made["show"], show);
    // Kept as it was given, and with no picture of a page it has not.
    let kept = kept_card(&s, &id);
    let pill_proto::cards::CardPayload::Structured { data, .. } = &kept.payload else { panic!("{kept:?}") };
    assert_eq!(*data, lunch()["data"]);
    let store = pill_hub::cards::Cards::open(&s.hub.config.data.join("cards"), None, None, Arc::new(ManualClock::at(T0))).unwrap();
    assert!(store.store().files(&kept.id).unwrap().is_empty());
    let got = app_read(&s, &member, "cards.get", json!({ "card": id, "thread": worker })).await.unwrap();
    assert_eq!(got["content"]["data"], lunch()["data"]);
    assert_eq!(got["content"]["summary"], "Zuma, Bait Maryam \u{b7} Closes Wednesday");

    // Wrong: one line, and nothing is made or changed.
    let half = json!({ "blocks": [{ "type": "text", "text": "Now" }, { "type": "metrics", "items": [{ "label": "Orders", "value": 318 }, { "label": "Refunds" }] }] });
    let why = "`blocks[1]` (metrics): `items[1].value` is missing";
    assert_eq!(call(&s, &worker, "card_create", merge(lunch(), json!({ "data": half }))).await.unwrap_err(), why);
    assert_eq!(call(&s, &worker, "card_update", json!({ "card": id, "data": half })).await.unwrap_err(), why);
    let toned = call(&s, &worker, "card_create", merge(lunch(), json!({ "accent": "#2f6fdb" }))).await.unwrap_err();
    assert!(toned.contains("takes no `accent`"), "{toned}");
    assert!(call(&s, &worker, "card_create", json!({ "title": "Lunch", "template": "blocks" })).await.unwrap_err().contains("`blocks` is missing"));
    assert_eq!(kept_card(&s, &id).version, 1);

    let changed = call(&s, &worker, "card_update", json!({ "card": id, "title": "Friday lunch", "data": { "blocks": [{ "type": "text", "text": "Bait Maryam it is" }] } })).await.unwrap();
    assert_eq!((changed["card"]["version"].as_u64(), changed["card"]["title"].as_str()), (Some(2), Some("Friday lunch")));
    assert_eq!(changed["show"], show);
    // Turned off, as any other.
    assert_eq!(call(&s, &worker, "card_revoke", json!({ "card": id })).await.unwrap()["card"]["status"], "revoked");
}

/// A `stat` kept before `good`, `goal` and `chart` meant anything is changed
/// as it always was; what is given for them now is read.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stat_from_before_is_changed_whatever_it_holds_by_the_new_names() {
    let s = start("blocks-older-stat", ON).await;
    let atlas = project(&s, "Atlas").await;
    let worker = thread(&s, Some(&atlas), "Worker").await;
    let made = call(&s, &worker, "card_create", json!({ "title": "Weight", "template": "stat", "data": { "value": 81.4, "good": "down", "goal": 78, "chart": "bars" } })).await.unwrap();
    let id = made["card"]["id"].as_str().unwrap().to_owned();
    // As a hub before those fields kept it, when they meant nothing.
    let db = rusqlite::Connection::open(s.hub.config.data.join("cards").join("cards.db")).unwrap();
    db.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
    assert_eq!(db.execute("UPDATE card SET body = replace(body, '\"goal\":78', '\"goal\":\"about 78\"') WHERE id = ?1", [&id]).unwrap(), 1);
    call(&s, &worker, "card_update", json!({ "card": id, "title": "Weight now" })).await.unwrap();
    let kept = serde_json::to_string(&kept_card(&s, &id).payload).unwrap();
    assert!(kept.contains("about 78") && kept.contains("Weight now"), "{kept}");
    // Data given now is held to them.
    let refused = call(&s, &worker, "card_update", json!({ "card": id, "data": { "value": 81, "goal": "about 78" } })).await.unwrap_err();
    assert!(refused.contains("`goal` must be a number"), "{refused}");
}

/// Every way to a public link refuses one, in plain words, before anyone is
/// asked and before an answer given is used up.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn no_way_to_a_public_link_takes_a_card_of_blocks() {
    let s = start("blocks-stay", ON).await;
    let member = Actor::Member { member: s.owner.clone() };
    let atlas = project(&s, "Atlas").await;
    let worker = thread(&s, Some(&atlas), "Worker").await;
    let made = call(&s, &worker, "card_create", lunch()).await.unwrap();
    let id = made["card"]["id"].as_str().unwrap().to_owned();
    // Of each way an agent has: refused alike, whatever it says with it.
    let refused = async |s: &Started, thread: &ThreadId, card: &str, more: Value| {
        let new = call(s, thread, "card_create", merge(public(lunch()), more.clone())).await.unwrap_err();
        assert_eq!(new, STAYS, "{more}");
        let put_out = call(s, thread, "card_update", merge(json!({ "card": card, "visibility": "public_link" }), more.clone())).await.unwrap_err();
        assert_eq!(put_out, STAYS, "{more}");
    };
    refused(&s, &worker, &id, json!({})).await;
    refused(&s, &worker, &id, json!({ "password": "correct horse", "expires_in_days": 1 })).await;
    refused(&s, &worker, &id, json!({ "no_expiry": true, "hide_preview_metadata": true })).await;
    assert_eq!(open_asks(&s).await, 0, "nobody is asked");

    // On an answer the member gave: for a card of the same title, and the
    // answer is not used up.
    let ask = asked(&s, &worker, "card_create", stat("Lunch")).await;
    answer(&s, &ask, "allow_once").await;
    refused(&s, &worker, &id, json!({ "approval": ask })).await;
    assert!(!spent(&s, &ask).await, "still there for the card it was given for");
    let shared = call(&s, &worker, "card_create", merge(stat("Lunch"), json!({ "approval": ask }))).await.unwrap();
    assert_eq!(shared["card"]["visibility"], "public_link", "the first templates are shared as ever: {shared}");

    // On blanket approval, and on his word in a turn of his own.
    blanket(&s, &atlas).await;
    refused(&s, &worker, &id, json!({})).await;
    let blanketed = call(&s, &worker, "card_create", merge(stat("Weight"), json!({ "data": { "value": 81.4, "good": "down", "goal": 78, "chart": "bars" } }))).await.unwrap();
    assert_eq!(blanketed["card"]["visibility"], "public_link", "a stat with the newer fields too: {blanketed}");
    let home = thread(&s, None, "Home").await;
    members_turn(&s, &home).await;
    let his = call(&s, &home, "card_create", lunch()).await.unwrap()["card"]["id"].as_str().unwrap().to_owned();
    refused(&s, &home, &his, json!({ "explicit_user_request": true })).await;
    let said = call(&s, &home, "card_create", merge(stat("Weight"), json!({ "explicit_user_request": true }))).await.unwrap();
    assert_eq!(said["card"]["visibility"], "public_link", "{said}");

    // His own press in the app.
    for more in [json!({}), json!({ "password": "correct horse" }), json!({ "no_expiry": true })] {
        let pressed = app_read(&s, &member, "cards.share", merge(json!({ "card": id }), more)).await.unwrap_err();
        assert_eq!(pressed, STAYS_FOR_MEMBER);
    }
    // Sent on a line.
    let sent = pill_hub::cards::channel::channel_card(&kept_card(&s, &id), "https://cards.example/c/hub", T0).unwrap_err();
    assert!(sent.contains("stays in Pill for now") && !sent.contains("visibility"), "{sent}");

    for card in [&id, &his] {
        let kept = kept_card(&s, card);
        assert_eq!((kept.visibility, kept.version), (pill_proto::cards::CardVisibility::InAppOnly, 1), "nothing of it changed");
    }
    assert_eq!(open_asks(&s).await, 0, "nobody is asked still");
}

/// Cards v2 V3: a card of blocks takes presses in the app, held to what it
/// declares and handed to the thread it is drawn in, behind that thread's
/// wall; and each `choice` on it is one it declares, as made and as changed.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_press_on_a_card_of_blocks_reaches_the_thread_it_is_drawn_in() {
    let s = start("blocks-pressed", ON).await;
    let member = Actor::Member { member: s.owner.clone() };
    let atlas = project(&s, "Atlas").await;
    let worker = thread(&s, Some(&atlas), "Worker").await;
    let sibling = thread(&s, Some(&atlas), "Sibling").await;
    let elsewhere = thread(&s, Some(&project(&s, "Other").await), "Elsewhere").await;
    let poll = |action: Value| json!({ "blocks": [{ "type": "text", "text": "Friday?" }, { "type": "choice", "action": action, "options": [{ "id": "a", "label": "Zuma" }, { "id": "b", "label": "Bait Maryam" }] }] });
    let schema = json!({ "type": "object", "required": ["choice"], "properties": { "action": { "const": "vote" }, "choice": { "enum": ["a", "b"] } }, "additionalProperties": false });
    let card = |data: Value| json!({ "title": "Lunch", "template": "blocks", "data": data, "actions": ["vote"], "action_schema": schema });

    let other = "`blocks[1]` (choice): its `action` is `pick`, which `actions` does not declare: add it there";
    let unnamed = "`blocks[1]` (choice): give it an `action`, one of `actions`: with none it sends `choose`, which `actions` does not declare";
    assert_eq!(call(&s, &worker, "card_create", card(poll(json!("pick")))).await.unwrap_err(), other);
    assert_eq!(call(&s, &worker, "card_create", card(poll(json!(null)))).await.unwrap_err(), unnamed);
    let made = call(&s, &worker, "card_create", card(poll(json!("vote")))).await.unwrap();
    let id = made["card"]["id"].as_str().unwrap().to_owned();
    // Its blocks and its actions are held to each other whichever changes.
    assert_eq!(call(&s, &worker, "card_update", json!({ "card": id, "data": poll(json!("pick")) })).await.unwrap_err(), other);
    let renamed = call(&s, &worker, "card_update", json!({ "card": id, "actions": ["pick"], "action_schema": {} })).await.unwrap_err();
    assert!(renamed.contains("its `action` is `vote`, which `actions` does not declare"), "{renamed}");
    assert_eq!(kept_card(&s, &id).version, 1);

    let press = async |payload: Value, drawn: &ThreadId| app_read(&s, &member, "cards.action", json!({ "card": id, "payload": payload, "thread": drawn })).await;
    let yes = json!({ "action": "vote", "choice": "b" });
    assert!(press(yes.clone(), &elsewhere).await.unwrap_err().contains("no card of this thread"));
    assert!(press(json!({ "action": "check", "item": "Friday?", "done": true }), &worker).await.unwrap_err().contains("not one this card declares"));
    assert!(press(json!({ "action": "vote", "choice": "c" }), &worker).await.unwrap_err().contains("/choice"));
    press(yes, &sibling).await.unwrap();
    let told = told_by_hub(&s, &sibling, "Card actions").await;
    assert!(told.text.contains("\"choice\":\"b\"") && told.text.lines().count() == 4, "the one press: {}", told.text);
    let theirs = worker.clone();
    let row = s.hub.record.read(move |store| store.find::<Thread>(theirs.as_str())).await.unwrap().unwrap();
    assert!(row.queued.iter().all(|m| !m.text.contains("Card actions")), "its own thread hears of none");
    // Still kept in Pill, whatever it declares.
    assert_eq!(call(&s, &worker, "card_update", json!({ "card": id, "visibility": "public_link" })).await.unwrap_err(), STAYS);
    call(&s, &worker, "card_revoke", json!({ "card": id })).await.unwrap();
    assert!(press(json!({ "action": "vote", "choice": "a" }), &worker).await.is_err());

    // With none declared, a poll takes presses in Pill as it is.
    let bare = call(&s, &worker, "card_create", lunch()).await.unwrap();
    app_read(&s, &member, "cards.action", json!({ "card": bare["card"]["id"], "payload": { "action": "choose", "choice": "a" } })).await.unwrap();
    told_by_hub(&s, &worker, "Card actions").await;
}

/// Cards v2 V5: a mini-app is given Pill's card kit only when it is made or
/// changed to have it, on a hub that offers it; every other page is as it
/// was; and one that has it keeps it where it is no longer offered.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_page_has_the_kit_only_when_it_is_made_to_have_it() {
    let loan = json!({ "title": "Loan", "html": "<pill-figure value=\"1240\" currency=\"AED\"></pill-figure>" });
    let s = start("kit-offered", ON).await;
    let member = Actor::Member { member: s.owner.clone() };
    let atlas = project(&s, "Atlas").await;
    let worker = thread(&s, Some(&atlas), "Worker").await;
    let read = async |id: &str| app_read(&s, &member, "cards.get", json!({ "card": id, "thread": worker })).await.unwrap()["content"].clone();
    let id_of = |made: &Value| made["card"]["id"].as_str().unwrap().to_owned();

    let bare = id_of(&call(&s, &worker, "card_create", loan.clone()).await.unwrap());
    let plain = read(&bare).await;
    assert!(!plain["page"].as_str().unwrap().contains("customElements") && plain.get("kit").is_none());
    let dressed = id_of(&call(&s, &worker, "card_create", merge(loan.clone(), json!({ "kit": 1 }))).await.unwrap());
    let got = read(&dressed).await;
    assert_eq!(got["kit"], 1);
    assert_eq!(got["page"].as_str().unwrap().replacen(KIT, "", 1), plain["page"].as_str().unwrap(), "the same page, and the kit");

    // Refused: another kit, a card with no page; and nothing is made or changed.
    let two = call(&s, &worker, "card_create", merge(loan.clone(), json!({ "kit": 2 }))).await.unwrap_err();
    assert_eq!(two, "`kit` is 1, the one there is, not 2");
    assert!(call(&s, &worker, "card_create", merge(loan.clone(), json!({ "kit": "1" }))).await.unwrap_err().contains("kit: invalid type"));
    assert!(call(&s, &worker, "card_create", merge(lunch(), json!({ "kit": 1 }))).await.unwrap_err().contains("alone: leave it out"));
    let poll = id_of(&call(&s, &worker, "card_create", lunch()).await.unwrap());
    assert!(call(&s, &worker, "card_update", json!({ "card": poll, "kit": 1 })).await.unwrap_err().contains("alone: leave it out"));
    assert_eq!(call(&s, &worker, "card_update", json!({ "card": bare, "kit": 0 })).await.unwrap_err(), "`kit` is 1, the one there is, not 0");
    assert_eq!((kept_card(&s, &poll).version, kept_card(&s, &bare).version), (1, 1));

    // Changed without a word of it, each is as it was; asked for, it is given.
    for id in [&bare, &dressed] {
        call(&s, &worker, "card_update", json!({ "card": id, "title": "Loan, again" })).await.unwrap();
    }
    assert_eq!((read(&bare).await["page"].clone(), read(&dressed).await["page"].clone()), (plain["page"].clone(), got["page"].clone()));
    call(&s, &worker, "card_update", json!({ "card": bare, "kit": 1 })).await.unwrap();
    assert_eq!(read(&bare).await["page"], got["page"]);

    // Not offered: refused, with a page made without it as ever.
    let off = start("kit-not-offered", "pill_link_cards").await;
    let there = thread(&off, Some(&project(&off, "Atlas").await), "Worker").await;
    assert_eq!(call(&off, &there, "card_create", merge(loan.clone(), json!({ "kit": 1 }))).await.unwrap_err(), KIT_NOT_OFFERED);
    let made = id_of(&call(&off, &there, "card_create", loan).await.unwrap());
    assert_eq!(call(&off, &there, "card_update", json!({ "card": made, "kit": 1 })).await.unwrap_err(), KIT_NOT_OFFERED);
    let kept = serde_json::to_string(&kept_card(&off, &made).payload).unwrap();
    assert!(!kept.contains("kit"), "{kept}");
}
