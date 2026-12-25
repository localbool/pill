//! What a chip's hover card is told by `entities.resolve`, past an
//! entity's title: a task's status, who has it and what it waits on; an
//! outcome's tasks by where they stand, its parts' too; a project's, an
//! ask's, a wiki page's, a page's, a routine's and a board post's few
//! facts. Never past the caller's sight: a waited task in a compartment the
//! caller does not see is "Another task", never its title.
//!
//! Run with `cargo test -p pill-hub --test threads entity_hover::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;
const DAY: i64 = 86_400_000;

fn as_thread(hub: &Hub, thread: &str) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), T0)
}

async fn start(name: &str) -> (Scratch, Hub, Client, String) {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    (scratch, hub, member, owner)
}

fn resolved(client: &mut Client, ids: &[&str]) -> Value {
    let answer = client.ask(json!({ "do": "read", "name": "entities.resolve", "args": { "ids": ids } }));
    assert_eq!(answer["ok"], true, "{answer}");
    answer["result"]["entities"].clone()
}

fn filed(member: &mut Client, args: Value) -> String {
    let answer = member.done("item.file", args);
    answer["output"]["item"].as_str().unwrap_or_else(|| panic!("no item: {answer}")).to_owned()
}

/// A role of a project, by what it is there (`hive`, `workhorse`).
fn role_of(member: &mut Client, project: &str, what: &str) -> String {
    let roles = member.get("rows", json!({ "kind": "role" }));
    roles
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["row"]["scope"]["project"] == project && row["row"]["project_role"] == what))
        .and_then(|row| row["row"]["id"].as_str())
        .unwrap_or_else(|| panic!("no {what} role: {roles}"))
        .to_owned()
}

/// The words a card shows hold no raw id and no mid-dot.
fn clean(entity: &Value) {
    for key in ["holder", "wait_summary", "proof_summary", "outcome_title", "summary", "statement", "schedule_summary", "last_line"] {
        if let Some(words) = entity[key].as_str() {
            assert!(!words.contains('\u{b7}'), "{key}: {words}");
            for prefix in ["itm_", "thr_", "out_", "prj_"] {
                assert!(!words.contains(prefix), "{key} names an id: {words}");
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_tasks_status_holder_and_wait_and_its_outcomes_counts_across_parts() {
    let (_scratch, hub, mut member, owner) = start("entity-hover-tasks").await;
    let project = member.created("project.create", json!({ "name": "Engineering" }));
    let workhorse = role_of(&mut member, &project, "workhorse");
    let outcome = member.created("outcome.create", json!({ "project": project, "title": "Daily-Driver UX" }));
    let part = member.created("outcome.create", json!({ "project": project, "parent": outcome, "title": "Chips" }));
    member.done("outcome.state", json!({ "outcome": outcome, "text": "Chips show   where each task stands." }));
    let hive = member.created("thread.create", json!({ "project": project, "title": "Plan the week" }));
    let worker = as_thread(&hub, &hive).created("thread.create", json!({ "project": project, "title": "Drag work", "role": workhorse }));

    // Left for Hive to place, so it stays queued (hub-direct dispatch would start it).
    let queued = filed(&mut member, json!({ "outcome": outcome, "title": "Polish the composer", "holder": { "kind": "agent", "role": workhorse }, "auto_dispatch": false }));
    let moving = filed(&mut member, json!({ "outcome": outcome, "title": "Fix drag-to-reorder", "claim": { "thread": worker, "lease": 3_600_000 } }));
    let stuck = filed(&mut member, json!({ "outcome": outcome, "title": "Book the venue", "claim": { "thread": worker, "lease": 3_600_000 } }));
    member.done("item.stuck", json!({ "item": stuck, "reason": "The venue has not answered." }));
    let waiting = filed(&mut member, json!({ "outcome": outcome, "title": "Ship the chips", "waits_on": [{ "on": { "kind": "item", "item": queued } }] }));
    let yours = filed(&mut member, json!({ "outcome": part, "title": "Pick the hover delay", "holder": { "kind": "member", "member": owner } }));
    let later = filed(&mut member, json!({ "outcome": part, "title": "Theme the card" }));
    member.done("item.park", json!({ "item": later, "until": T0 + 3 * DAY }));
    let closed = filed(&mut member, json!({ "outcome": part, "title": "Read the hover docs" }));
    member.done("item.close", json!({ "item": closed, "proof": { "kind": "manual", "note": "Read   the whole page,\nkept the notes." } }));
    let dropped = filed(&mut member, json!({ "outcome": outcome, "title": "Old tooltip" }));
    member.done("item.drop", json!({ "item": dropped, "note": "The hover card replaces it." }));

    let all = resolved(&mut member, &[&queued, &moving, &stuck, &waiting, &yours, &later, &closed, &dropped, &outcome, &part]);
    let status = |id: &str| all[id]["task_status"].as_str().unwrap_or_else(|| panic!("{id}: {all}")).to_owned();
    assert_eq!(status(&queued), "queued");
    assert_eq!(status(&moving), "in_progress");
    assert_eq!(status(&stuck), "stuck");
    assert_eq!(status(&waiting), "waiting");
    assert_eq!(status(&yours), "you");
    assert_eq!(status(&later), "later");
    assert_eq!(status(&closed), "closed");
    assert_eq!(status(&dropped), "dropped");
    // What every chip reads stays as it was.
    for id in [&queued, &outcome] {
        for key in ["kind", "id", "title", "project", "project_name", "state"] {
            assert!(all[id.as_str()].get(key).is_some(), "{key} of {id}: {all}");
        }
    }

    assert_eq!(all[&queued]["holder"], "Workhorse", "{}", all[&queued]);
    assert_eq!(all[&queued]["outcome_title"], "Daily-Driver UX");
    assert_eq!(all[&queued]["outcome_id"], outcome.as_str());
    assert_eq!(all[&queued]["behind"], 1, "the task waiting on it: {}", all[&queued]);
    assert_eq!(all[&moving]["holder"], "Workhorse", "the claiming thread's role: {}", all[&moving]);
    assert_eq!(all[&moving]["claim_state"], "quiet", "{}", all[&moving]);
    assert_eq!(all[&stuck]["wait_summary"], "The venue has not answered.");
    assert_eq!(all[&waiting]["wait_summary"], "Polish the composer", "the member sees the waited task: {}", all[&waiting]);
    assert_eq!(all[&yours]["holder"], "You");
    assert_eq!(all[&yours]["wait_summary"], "Waiting on you");
    assert_eq!(all[&yours]["outcome_title"], "Chips");
    assert_eq!(all[&closed]["proof_summary"], "Read the whole page, kept the notes.");
    assert!(all[&closed]["closed_at"].as_i64().is_some_and(|at| at > 0), "{}", all[&closed]);
    assert_eq!(all[&dropped]["proof_summary"], "The hover card replaces it.");
    for id in [&queued, &moving, &stuck, &waiting, &yours, &later, &closed, &dropped] {
        clean(&all[id.as_str()]);
        assert!(all[id.as_str()]["holder"].is_string(), "{}", all[id.as_str()]);
    }
    assert!(all[&queued].get("closed_at").is_none() && all[&queued].get("proof_summary").is_none(), "{}", all[&queued]);

    // The outcome counts its own tasks and its part's; the part its own alone.
    assert_eq!(all[&outcome]["counts"], json!({ "in_progress": 1, "queued": 1, "waiting": 3, "stuck": 1, "closed": 1, "dropped": 1 }), "{}", all[&outcome]);
    assert_eq!(all[&outcome]["parts"], 1);
    assert_eq!(all[&outcome]["statement"], "Chips show where each task stands.");
    assert_eq!(all[&part]["counts"], json!({ "in_progress": 0, "queued": 0, "waiting": 2, "stuck": 0, "closed": 1, "dropped": 0 }), "{}", all[&part]);

    // A thread of the project is told the same, with the member as its holder by name: a task the member holds waits
    // on the member, and is never "you" (nor "You", nor "Waiting on you") to an agent.
    let mut thread = as_thread(&hub, &worker);
    let seen = resolved(&mut thread, &[&yours, &waiting, &outcome]);
    assert_eq!(seen[&yours]["task_status"], "waiting", "{seen}");
    assert_eq!(seen[&yours]["holder"], "Its owner", "{seen}");
    assert_eq!(seen[&yours]["wait_summary"], "Waiting on Its owner", "{seen}");
    assert!(!seen.to_string().contains("\"you\"") && !seen.to_string().contains("You") && !seen.to_string().contains("on you"), "{seen}");
    assert_eq!(seen[&waiting]["wait_summary"], "Polish the composer");
    // Its counts are the member's: the member's task waits in either view.
    assert_eq!(seen[&outcome]["counts"], all[&outcome]["counts"], "{seen}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_waited_task_past_the_callers_sight_is_never_named() {
    let (_scratch, hub, mut member, _owner) = start("entity-hover-sight").await;
    let open = member.created("project.create", json!({ "name": "Engineering" }));
    let sealed_project = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "A", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": sealed_project, "compartment": sealed }));
    let theirs = filed(&mut member, json!({ "project": sealed_project, "title": "Their secret launch date" }));
    let ours = filed(&mut member, json!({ "project": open, "title": "Announce the launch" }));
    member.done("item.wait", json!({ "item": ours, "on": [{ "on": { "kind": "item", "item": theirs } }] }));
    let eng = member.created("thread.create", json!({ "project": open, "title": "Gateway work" }));
    let sealed_outcome = member.created("outcome.create", json!({ "project": sealed_project, "title": "Their launch" }));

    let all = resolved(&mut member, &[&ours]);
    assert_eq!(all[&ours]["wait_summary"], "Their secret launch date", "the member sees both: {all}");

    let mut thread = as_thread(&hub, &eng);
    let seen = resolved(&mut thread, &[&ours, &theirs, &sealed_outcome, &sealed_project]);
    assert_eq!(seen[&ours]["task_status"], "waiting", "{seen}");
    assert_eq!(seen[&ours]["wait_summary"], "Another task", "{seen}");
    assert!(!seen.to_string().contains("secret"), "never told: {seen}");
    assert!(seen.get(&theirs).is_none() && seen.get(&sealed_outcome).is_none() && seen.get(&sealed_project).is_none(), "{seen}");

    // An open ask in each project: the sealed one's is counted for the member, and never reaches the thread.
    let choice = |q: &str| json!([{ "id": "d", "kind": "choice", "question": q, "required": true, "options": [{ "id": "a", "label": "Yes", "consequence": "." }, { "id": "b", "label": "No", "consequence": "." }] }]);
    let sealed_thread = member.created("thread.create", json!({ "project": sealed_project, "title": "Their launch work" }));
    member.done("ask.raise", json!({ "thread": sealed_thread, "title": "Move their secret date?", "context": "Their launch date is secret.", "blocking": false, "parts": choice("Move it?") }));
    member.done("ask.raise", json!({ "thread": eng, "title": "Ship the gateway?", "context": "The gateway work is done.", "blocking": false, "parts": choice("Ship it?") }));
    let mine = resolved(&mut member, &[&open, &sealed_project]);
    assert_eq!(mine[&open]["counts"]["asks_open"], 1, "{mine}");
    assert_eq!(mine[&sealed_project]["counts"]["asks_open"], 1, "the member sees the sealed project's ask: {mine}");
    let counts = resolved(&mut thread, &[&open, &sealed_project, &sealed_thread]);
    assert_eq!(counts[&open]["counts"]["asks_open"], 1, "its own project's ask, and only that: {counts}");
    assert!(counts.get(&sealed_project).is_none() && counts.get(&sealed_thread).is_none(), "{counts}");
    assert!(!counts.to_string().contains("secret"), "never told: {counts}");
}

/// `#6553` M7: a task the member moved out of a sealed project, as an older
/// record kept it, still held for a role of that sealed project (a move now
/// lets go of it, `#11917`). A thread of the open project it now sits in is
/// told "An agent", as for a role that is not there, never the sealed
/// role's name; the member is told the name.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_holder_role_past_the_callers_sight_is_never_named() {
    let (_scratch, hub, mut member, _owner) = start("entity-hover-holder-role").await;
    let open = member.created("project.create", json!({ "name": "Engineering" }));
    let sealed_project = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "A", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": sealed_project, "compartment": sealed }));
    // Named apart from the open project's, so its name is caught if it leaks.
    let theirs = member.created("role.create", json!({ "scope": { "kind": "project", "project": sealed_project }, "name": "Vault Keeper" }));
    let ours = role_of(&mut member, &open, "workhorse");
    let moved = filed(&mut member, json!({ "project": sealed_project, "title": "Draft the announcement", "holder": { "kind": "agent", "role": theirs }, "auto_dispatch": false }));
    member.done("item.move", json!({ "item": moved, "project": open }));
    // A move today lets go of a role of the project the task left; no
    // command holds an open task for a sealed role (`item.file`, `item.hold`
    // refuse another project's role).
    assert_eq!(resolved(&mut member, &[&moved])[&moved]["holder"], "Nobody", "the premise: the move let go of the sealed role");
    // As a record from before `#11917` kept it: moved, and still the sealed role's.
    let raw = rusqlite::Connection::open(hub.config.record_path()).unwrap();
    raw.busy_timeout(Duration::from_secs(10)).unwrap();
    let changed = raw
        .execute(
            "UPDATE r_item SET body = json_set(body, '$.holder', json_object('kind', 'agent', 'role', ?1)), holder_kind = 'agent', holder_ref = ?1 WHERE id = ?2",
            [theirs.as_str(), moved.as_str()],
        )
        .unwrap();
    assert_eq!(changed, 1, "{moved} is kept");
    drop(raw);
    let kept = filed(&mut member, json!({ "project": open, "title": "Polish the composer", "holder": { "kind": "agent", "role": ours }, "auto_dispatch": false }));
    let eng = member.created("thread.create", json!({ "project": open, "title": "Gateway work" }));

    let all = resolved(&mut member, &[&moved, &kept]);
    assert_eq!(all[&moved]["holder"], "Vault Keeper", "the member sees the sealed role: {all}");
    assert_eq!(all[&moved]["project"], open.as_str(), "the premise: it moved and kept its holder: {all}");

    let mut thread = as_thread(&hub, &eng);
    let seen = resolved(&mut thread, &[&moved, &kept]);
    assert_eq!(seen[&moved]["task_status"], "queued", "the open thread sees the task: {seen}");
    assert_eq!(seen[&moved]["holder"], "An agent", "a sealed role reads as one that is not there: {seen}");
    assert_eq!(seen[&kept]["holder"], "Workhorse", "its own project's role is still named: {seen}");
    assert!(!seen.to_string().contains(&theirs), "never the sealed role's id: {seen}");
    assert!(!seen.to_string().contains("Vault Keeper"), "never the sealed role's name: {seen}");
    clean(&seen[&moved]);
}

/// `#6553` M7, `#7074` m1/m3: a workspace role is the workspace's own, so
/// it is named only to a reader who sees what no project holds
/// (`Scope::Workspace => sees_unowned`, as `Seer::see` reads role rows):
/// the member and an open project's thread. A thread wholly in a sealed
/// compartment, and one that straddles a wall, are never told it, on a task
/// it holds nor on a thread in it, the same as for a role that is not
/// there. (A thread's own harness, set as it was made, is the thread's.)
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_workspace_role_is_named_only_to_a_reader_who_sees_the_workspaces_own() {
    let (_scratch, hub, mut member, _owner) = start("entity-hover-workspace-role").await;
    member.harness("a-harness");
    let open = member.created("project.create", json!({ "name": "Engineering" }));
    let sealed_project = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "A", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": sealed_project, "compartment": sealed }));
    // Only the hub writes a workspace role (one an older record brought over).
    let create: pill_proto::command::RoleCreate = serde_json::from_value(json!({ "scope": { "kind": "workspace" }, "name": "Night Watch", "harness": "a-harness" })).unwrap();
    let applied = hub
        .record
        .apply(pill_proto::Envelope::new("workspace-role", pill_proto::Actor::Hub, pill_proto::command::Command::RoleCreate(create)))
        .await
        .unwrap_or_else(|why| panic!("the hub writes a workspace role: {why:?}"));
    let watch = match &applied.output {
        pill_proto::Output::Created { row } => row.id.clone(),
        other => panic!("{other:?}"),
    };

    // Only a thread names a role: each is started by a discussion of the open
    // project, and the member moves what is to be sealed across the wall.
    let in_role = |member: &mut Client, title: &str| -> (String, String) {
        let root = member.created("thread.create", json!({ "project": open, "title": format!("{title}, planned") }));
        let worker = as_thread(&hub, &root).created("thread.create", json!({ "project": open, "title": title, "role": watch, "parent": { "thread": root, "as": "helper" } }));
        (root, worker)
    };
    let (_, open_watch) = in_role(&mut member, "Open watch");
    // Wholly in the sealed compartment: it and its root both moved there.
    let (vault_root, vault_watch) = in_role(&mut member, "Vault watch");
    member.done("thread.move", json!({ "thread": vault_root, "project": sealed_project }));
    member.done("thread.move", json!({ "thread": vault_watch, "project": sealed_project }));
    // A straddler: its root moved into the sealed project, itself left open.
    let (crossed_root, crossed) = in_role(&mut member, "Crossed");
    member.done("thread.move", json!({ "thread": crossed_root, "project": sealed_project }));
    let eng = member.created("thread.create", json!({ "project": open, "title": "Gateway work" }));
    let held = |member: &mut Client, project: &str, title: &str| filed(member, json!({ "project": project, "title": title, "holder": { "kind": "agent", "role": watch }, "auto_dispatch": false }));
    let open_held = held(&mut member, &open, "Watch the gateway");
    let vault_held = held(&mut member, &sealed_project, "Watch the vault");
    let vault_claimed = filed(&mut member, json!({ "project": sealed_project, "title": "Count the vault", "claim": { "thread": vault_watch, "lease": 3_600_000 } }));

    // The member and an open project's thread: named.
    let all = resolved(&mut member, &[&open_watch, &vault_watch, &crossed, &open_held, &vault_held]);
    let mut eng_client = as_thread(&hub, &eng);
    let opened = resolved(&mut eng_client, &[&open_watch, &open_held]);
    for (who, seen, threads, items) in [("the member", &all, vec![&open_watch, &vault_watch, &crossed], vec![&open_held, &vault_held]), ("an open thread", &opened, vec![&open_watch], vec![&open_held])] {
        for thread in threads {
            assert_eq!(seen[thread.as_str()]["role_name"], "Night Watch", "{who}: {seen}");
        }
        for item in items {
            assert_eq!(seen[item.as_str()]["holder"], "Night Watch", "{who}: {seen}");
        }
    }

    // Wholly in the sealed compartment: never its name.
    let reader = member.created("thread.create", json!({ "project": sealed_project, "title": "Vault reading" }));
    let mut sealed_client = as_thread(&hub, &reader);
    let kept = resolved(&mut sealed_client, &[&vault_watch, &vault_held, &vault_claimed]);
    assert!(kept.get(&vault_watch).is_some() && kept.get(&vault_held).is_some() && kept.get(&vault_claimed).is_some(), "the premise: it sees its compartment's own: {kept}");
    assert!(kept[&vault_watch].get("role_name").is_none(), "{kept}");
    assert_eq!(kept[&vault_held]["holder"], "An agent", "a workspace role reads as one that is not there: {kept}");
    assert!(kept[&vault_claimed].get("claim_state").is_some(), "the premise: it sees the claiming thread: {kept}");
    for entity in kept.as_object().unwrap().values() {
        clean(entity);
    }

    // A straddler, reading itself: the same.
    let mut crossed_client = as_thread(&hub, &crossed);
    let itself = resolved(&mut crossed_client, &[&crossed]);
    assert!(itself.get(&crossed).is_some(), "the premise: it sees itself: {itself}");
    assert!(itself[&crossed].get("role_name").is_none(), "{itself}");
    for told in [&kept, &itself] {
        let said = told.to_string();
        assert!(!said.contains("Night Watch") && !said.contains(&watch), "never the workspace role: {said}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn threads_asks_wiki_pages_routines_and_board_posts_carry_their_facts() {
    let (_scratch, hub, mut member, _owner) = start("entity-hover-kinds").await;
    let project = member.created("project.create", json!({ "name": "Engineering" }));
    let workhorse = role_of(&mut member, &project, "workhorse");
    let discussion = member.created("thread.create", json!({ "project": project, "title": "Plan the week" }));
    let own = member.created("thread.create", json!({ "project": project, "title": "My notes" }));
    let worker = as_thread(&hub, &discussion).created("thread.create", json!({ "project": project, "title": "Drag work", "role": workhorse }));
    let open_outcome = member.created("outcome.create", json!({ "project": project, "title": "Daily-Driver UX" }));
    let _part = member.created("outcome.create", json!({ "project": project, "parent": open_outcome, "title": "Chips" }));

    // An open ask on the worker: it needs the member.
    let raised = member.done(
        "ask.raise",
        json!({ "thread": worker, "title": "Which delay?", "context": "The card opens after a pause; pick how long.", "blocking": false, "parts": [{ "id": "d", "kind": "choice", "question": "Which delay?", "required": true, "options": [{ "id": "a", "label": "Short", "consequence": "." }, { "id": "b", "label": "Long", "consequence": "." }] }] }),
    );
    let ask = raised["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask: {raised}")).to_owned();

    member.done("wiki.write", json!({ "project": project, "slug": "hover-cards", "title": "Hover cards", "summary": "How   chips preview what they name", "body": "One shared card.", "change_summary": "Written" }));
    let wiki = member
        .get("rows", json!({ "kind": "wiki_page" }))
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["row"]["slug"] == "hover-cards").and_then(|r| r["row"]["id"].as_str().map(str::to_owned)))
        .expect("the wiki page");
    let page = member.created("page.create", json!({ "project": project, "title": "Hover plan", "kind": "markdown", "content": "# Plan" }));
    let routine = member.created("routine.create", json!({ "scope": { "kind": "project", "project": project }, "name": "Morning sweep", "when": { "kind": "every", "interval": DAY }, "does": { "kind": "turn", "text": "Sweep" } }));
    member.done("board.create_channel", json!({ "project": project, "path": "waves/active" }));
    member.done("board.task_create", json!({ "project": project, "channel": "waves/active", "text": "Chip hover ready\nThe card shows each task's state and who has it." }));
    let post = member
        .get("rows", json!({ "kind": "board_post" }))
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["row"]["path"] == "waves/active").and_then(|r| r["row"]["id"].as_str().map(str::to_owned)))
        .expect("the board post");

    let all = resolved(&mut member, &[&discussion, &own, &worker, &ask, &wiki, &page, &routine, &post, &project, &open_outcome]);
    assert_eq!(all[&discussion]["thread_kind"], "discussion", "{}", all[&discussion]);
    assert_eq!(all[&discussion]["role_name"], "Hive");
    assert_eq!(all[&own]["thread_kind"], "discussion", "{}", all[&own]);
    assert_eq!(all[&worker]["thread_kind"], "worker", "{}", all[&worker]);
    assert_eq!(all[&worker]["role_name"], "Workhorse");
    assert_eq!(all[&worker]["needs_you"], true, "{}", all[&worker]);
    assert!(all[&discussion].get("needs_you").is_none(), "{}", all[&discussion]);

    assert_eq!(all[&ask]["summary"], "The card opens after a pause; pick how long.", "{}", all[&ask]);
    assert!(all[&ask]["created_at"].as_i64().is_some(), "{}", all[&ask]);
    assert_eq!(all[&wiki]["slug"], "hover-cards", "{}", all[&wiki]);
    assert_eq!(all[&wiki]["summary"], "How chips preview what they name");
    assert_eq!(all[&wiki]["version"], 1);
    assert_eq!(all[&wiki]["pinned"], false);
    assert_eq!(all[&wiki]["stale"], false);
    assert!(all[&wiki]["updated_at"].as_i64().is_some());
    assert_eq!(all[&page]["version"], 1, "{}", all[&page]);
    assert!(all[&page]["updated_at"].as_i64().is_some());
    assert_eq!(all[&routine]["schedule_summary"], "Every day", "{}", all[&routine]);
    assert_eq!(all[&post]["channel"], "waves/active", "{}", all[&post]);
    assert!(all[&post]["seq"].as_u64().is_some_and(|seq| seq > 0), "{}", all[&post]);
    assert!(all[&post]["created_at"].as_i64().is_some(), "{}", all[&post]);
    assert!(all[&post]["author"].is_string(), "{}", all[&post]);
    assert_eq!(all[&post]["summary"], "The card shows each task's state and who has it.", "{}", all[&post]);
    assert!(all[&post]["title"].as_str().is_some_and(|t| t.contains("Chip hover ready")), "{}", all[&post]);
    assert!(all[&post]["state"].is_string(), "a task post's state: {}", all[&post]);
    // One open outcome (its part is not counted again), no thread running, the ask on the worker.
    assert_eq!(all[&project]["counts"], json!({ "outcomes_open": 1, "threads_running": 0, "asks_open": 1 }), "{}", all[&project]);
    assert_eq!(all[&open_outcome]["counts"], json!({ "in_progress": 0, "queued": 0, "waiting": 0, "stuck": 0, "closed": 0, "dropped": 0 }));
    for entity in all.as_object().unwrap().values() {
        clean(entity);
    }
}
