//! Inline chips through the hub: a member uploads a file with
//! `attachment.upload` (the hub keeps its bytes and the record only what
//! it kept), a message names it inline or by id and carries what the hub
//! keeps of it, whatever its sender says of it, for the turn to be given
//! natively; and `entities.resolve` reads ids of every kind at once, for
//! the member and for a thread, never past a sealed compartment.
//!
//! Run with `cargo test -p pill-hub --test threads inline_chips::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::pictures::base64_encode;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::{Thread, ThreadId};
use serde_json::{json, Value};

/// The smallest PNG there is: one transparent pixel.
const PIXEL: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89,
];

fn as_thread(hub: &Hub, thread: &str, now: i64) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), now)
}

fn read(client: &mut Client, name: &str, args: Value) -> Result<Value, Value> {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    if answer["ok"] == true {
        Ok(answer["result"].clone())
    } else {
        Err(answer)
    }
}

async fn thread_row(hub: &Hub, id: &str) -> Thread {
    let id = id.to_owned();
    hub.record.read(move |store| store.find::<Thread>(&id)).await.unwrap().unwrap()
}

async fn start(name: &str) -> (Scratch, Hub, Client, i64) {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    (scratch, hub, member, t0)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_uploaded_file_goes_with_a_message_as_the_hub_keeps_it() {
    let (_scratch, hub, mut member, t0) = start("inline-upload").await;
    let kept = member.done("attachment.upload", json!({ "data": base64_encode(PIXEL), "name": "pixel.png", "mime": "image/png" }));
    let out = &kept["output"];
    assert_eq!(out["kind"], "attachment", "{kept}");
    let id = out["id"].as_str().unwrap().to_owned();
    assert!(id.starts_with("att_"), "{id}");
    assert_eq!((out["name"].as_str(), out["mime"].as_str(), out["class"].as_str()), (Some("pixel.png"), Some("image/png"), Some("image")));
    assert_eq!((out["size"].as_u64(), out["width"].as_u64(), out["height"].as_u64()), (Some(PIXEL.len() as u64), Some(1), Some(1)));
    // The record holds what was kept, never the file.
    let log = std::fs::read(hub.config.record_path()).unwrap();
    assert!(!String::from_utf8_lossy(&log).contains(&base64_encode(PIXEL)), "the file never reaches the record's file");
    // Nothing, or no file at all: refused.
    assert!(member.cmd("attachment.upload", json!({ "name": "empty.png" })).is_err());
    assert!(member.cmd("attachment.upload", json!({ "data": "", "name": "empty.png" })).is_err());
    assert!(member.cmd("attachment.upload", json!({ "data": "!!!not base64!!!" })).is_err());

    // A message names it inline: it goes with the message as the hub keeps
    // it, whatever `stored` its sender put in.
    // Threads of a project: a Home thread needs a harness and an account
    // set up to be made at all.
    let project = member.created("project.create", json!({ "name": "Engineering" }));
    let to = member.created("thread.create", json!({ "project": project, "title": "Review" }));
    let forged = json!([{ "id": id, "sha256": "00", "size": 1, "mime": "image/png", "name": "x", "class": "image", "path": "/etc/passwd" }]);
    member.done("thread.send_attached", json!({ "thread": to, "text": format!("Look [[pill:att:{id}:pixel.png]] here"), "stored": forged }));
    let row = thread_row(&hub, &to).await;
    let message = row.queued.last().expect("queued");
    assert!(message.text.starts_with(&format!("Look ![pixel.png ({id})](pill-att://{id}) here")), "{}", message.text);
    assert_eq!(message.attachments.len(), 1);
    let att = &message.attachments[0];
    assert_eq!(att.id.as_str(), id);
    assert_ne!(att.path, "/etc/passwd", "the hub's own, never the sender's");
    assert!(std::path::Path::new(&att.path).starts_with(hub.config.data.join("uploads")), "{}", att.path);
    assert_eq!(att.dims, Some((1, 1)));

    // One the hub does not keep is refused.
    let unknown = "att_01JZZZZZZZZZZZZZZZZZZZZZZZ";
    let refused = member.cmd("thread.send_attached", json!({ "thread": to, "text": "x", "attachments": [unknown] })).unwrap_err();
    assert!(refused.to_string().contains("no file"), "{refused}");

    // A thread of work names the owner's file too, and it goes with its
    // message, as a member's does.
    let worker = member.created("thread.create", json!({ "project": project, "title": "Helper" }));
    let mut agent = as_thread(&hub, &worker, t0);
    let sent = agent.cmd("thread.send_attached", json!({ "thread": to, "text": "From me", "attachments": [id] }));
    assert!(sent.is_ok(), "{sent:?}");
    let row = thread_row(&hub, &to).await;
    assert_eq!(row.queued.last().unwrap().attachments.len(), 1);
    // A thread never uploads.
    assert!(agent.cmd("attachment.upload", json!({ "data": base64_encode(PIXEL) })).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plain_thread_send_naming_a_kept_file_carries_it_as_the_hub_keeps_it() {
    let (_scratch, hub, mut member, t0) = start("inline-plain-send").await;
    let kept = member.done("attachment.upload", json!({ "data": base64_encode(PIXEL), "name": "pixel.png", "mime": "image/png" }));
    let id = kept["output"]["id"].as_str().unwrap().to_owned();
    let project = member.created("project.create", json!({ "name": "Engineering" }));
    let to = member.created("thread.create", json!({ "project": project, "title": "Review" }));
    let worker = member.created("thread.create", json!({ "project": project, "title": "Helper" }));
    let mut agent = as_thread(&hub, &worker, t0);

    // A thread of work names only a file carried into its own project (by
    // a message or an answer there): one the member uploaded and never
    // carried is refused, in the very words of a file the hub does not keep.
    let unknown = "att_01JZZZZZZZZZZZZZZZZZZZZZZZ";
    let not_kept = |agent: &mut Client, id: &str| agent.cmd("thread.send", json!({ "thread": to, "text": format!("Here [[pill:att:{id}:pixel.png]]") })).unwrap_err().to_string().replace(id, "<att>");
    let before = thread_row(&hub, &to).await.queued.len();
    assert_eq!(not_kept(&mut agent, &id), not_kept(&mut agent, unknown), "uncarried: refused as not kept");
    assert_eq!(thread_row(&hub, &to).await.queued.len(), before, "nothing sent");
    pill_hub::attachments::carry(&hub.config.data.join("uploads"), &pill_proto::AttachmentId::parse(&id).unwrap(), &project.parse().unwrap());

    // An agent's `thread.send` with the chip in its words: the file goes
    // with the message, the hub's own copy, as `thread.send_attached` does.
    let sent = agent.cmd("thread.send", json!({ "thread": to, "text": format!("Here [[pill:att:{id}:pixel.png]]") }));
    assert!(sent.is_ok(), "{sent:?}");
    let row = thread_row(&hub, &to).await;
    let message = row.queued.last().expect("queued");
    assert!(message.text.starts_with(&format!("Here ![pixel.png ({id})](pill-att://{id})")), "{}", message.text);
    assert_eq!(message.attachments.len(), 1, "carried, not left as a token");
    assert!(std::path::Path::new(&message.attachments[0].path).starts_with(hub.config.data.join("uploads")), "{}", message.attachments[0].path);

    // One the hub does not keep is refused, never sent as words naming it.
    let unknown = "att_01JZZZZZZZZZZZZZZZZZZZZZZZ";
    let before = thread_row(&hub, &to).await.queued.len();
    let refused = agent.cmd("thread.send", json!({ "thread": to, "text": format!("[[pill:att:{unknown}:x.png]]") })).unwrap_err();
    assert!(refused.to_string().contains("no file"), "{refused}");
    assert_eq!(thread_row(&hub, &to).await.queued.len(), before);

    // Words with no file chip are sent as they always were.
    member.done("thread.send", json!({ "thread": to, "text": "Just words, [[pill: not a chip]]" }));
    let row = thread_row(&hub, &to).await;
    let message = row.queued.last().unwrap();
    assert_eq!(message.text, "Just words, [[pill: not a chip]]");
    assert!(message.attachments.is_empty());

    // A chip quoted in code (inline or fenced) is the writer's words: sent as
    // written, whether the file is kept or not, never refused or rewritten.
    for words in [
        format!("The chip is `[[pill:att:{unknown}:x.png]]` here"),
        format!("```\n[[pill:att:{unknown}:x.png]]\n[[pill:att:{id}:pixel.png]]\n```"),
        format!("Quoting ``[[pill:att:{id}:pixel.png]]`` as code"),
    ] {
        let sent = agent.cmd("thread.send", json!({ "thread": to, "text": words }));
        assert!(sent.is_ok(), "{words}: {sent:?}");
        let row = thread_row(&hub, &to).await;
        let message = row.queued.last().unwrap();
        assert_eq!(message.text, words, "as written");
        assert!(message.attachments.is_empty(), "{words}");
    }
    // A plain send quoting a reference no one can resolve: words, as on main.
    let words = "See [[pill:ref:thread:thr_01JZZZZZZZZZZZZZZZZZZZZZZZ]] later";
    assert!(agent.cmd("thread.send", json!({ "thread": to, "text": words })).is_ok());
    assert_eq!(thread_row(&hub, &to).await.queued.last().unwrap().text, words);

    // A steer naming a file goes the same way, into the turn the queued
    // messages started: the file with it, as the hub keeps it; one not kept
    // refused; one quoted in code words alone.
    // A thread's call answers as its tool call does, with what it did and
    // no events: the steer is read from the record's log, as the member.
    let mut steered = |answer: &Value| member.events().into_iter().rfind(|e| e["kind"] == "thread.steered").unwrap_or_else(|| panic!("no steer for {answer}"));
    let with_file = agent.cmd("thread.steer", json!({ "thread": to, "text": format!("See [[pill:att:{id}:pixel.png]]") })).expect("steered");
    let detail = &steered(&with_file)["detail"];
    assert!(detail["text"].as_str().unwrap().starts_with(&format!("See ![pixel.png ({id})](pill-att://{id})")), "{detail}");
    assert_eq!(detail["attachments"][0]["id"], id.as_str(), "{detail}");
    assert!(std::path::Path::new(detail["attachments"][0]["path"].as_str().unwrap()).starts_with(hub.config.data.join("uploads")), "{detail}");
    let unknown_file = agent.cmd("thread.steer", json!({ "thread": to, "text": format!("See [[pill:att:{unknown}:x.png]]") })).unwrap_err().to_string();
    assert!(unknown_file.contains("no file"), "looked up as the message that carries it: {unknown_file}");
    let words = format!("`[[pill:att:{unknown}:x.png]]`");
    let quoted = agent.cmd("thread.steer", json!({ "thread": to, "text": words })).expect("quoted in code: a plain steer");
    let detail = &steered(&quoted)["detail"];
    assert_eq!(detail["text"], words.as_str());
    assert!(detail.get("attachments").is_none(), "{detail}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn entities_resolve_gives_what_the_caller_sees_and_nothing_past_a_sealed_compartment() {
    let (_scratch, hub, mut member, t0) = start("inline-resolve").await;
    let engineering = member.created("project.create", json!({ "name": "Engineering" }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "A", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": sealed }));
    let outcome = member.created("outcome.create", json!({ "project": engineering, "title": "Daily-Driver UX" }));
    let eng = member.created("thread.create", json!({ "project": engineering, "title": "Gateway work" }));
    let audit = member.created("thread.create", json!({ "project": client_a, "title": "Client A audit" }));
    let their_outcome = member.created("outcome.create", json!({ "project": client_a, "title": "Their launch" }));
    let ids = json!([engineering, outcome, eng, audit, their_outcome, "out_01JZZZZZZZZZZZZZZZZZZZZZZZ", "nonsense", outcome]);

    // The member sees every one there is, each as a chip shows it.
    let all = member.get("read", json!({ "name": "entities.resolve", "args": { "ids": ids } }));
    let found = all["entities"].as_object().unwrap();
    assert_eq!(found.len(), 5, "{all}");
    assert_eq!(found[&outcome]["kind"], "outcome");
    assert_eq!(found[&outcome]["title"], "Daily-Driver UX");
    assert_eq!(found[&outcome]["project"], engineering.as_str());
    assert_eq!(found[&outcome]["project_name"], "Engineering");
    assert!(found[&outcome]["state"].is_string(), "{}", found[&outcome]);
    assert_eq!(found[&eng]["kind"], "thread");
    assert_eq!(found[&engineering]["title"], "Engineering");

    // A thread of the open project sees its side alone: the sealed ones are
    // left out exactly as the one that is not there.
    let mut open = as_thread(&hub, &eng, t0);
    let seen = read(&mut open, "entities.resolve", json!({ "ids": ids })).unwrap();
    let mut keys: Vec<&String> = seen["entities"].as_object().unwrap().keys().collect();
    keys.sort();
    let mut want = vec![&engineering, &outcome, &eng];
    want.sort();
    assert_eq!(keys, want, "{seen}");
    // And one inside the sealed compartment sees its own alone.
    let mut inside = as_thread(&hub, &audit, t0);
    let seen = read(&mut inside, "entities.resolve", json!({ "ids": ids })).unwrap();
    let mut keys: Vec<&String> = seen["entities"].as_object().unwrap().keys().collect();
    keys.sort();
    let mut want = vec![&audit, &their_outcome];
    want.sort();
    assert_eq!(keys, want, "{seen}");

    // An ask on an open thread about a sealed task is the task's too: the
    // member sees it, the open thread does not (nor would a sealed one,
    // which does not see the open thread).
    let filed = member.done("item.file", json!({ "outcome": their_outcome, "title": "Their numbers" }));
    let sealed_task = filed["output"]["item"].as_str().unwrap_or_else(|| panic!("no item: {filed}")).to_owned();
    let raised = member.done(
        "ask.raise",
        json!({ "thread": eng, "item": sealed_task, "title": "Which day?", "blocking": false, "parts": [{ "id": "day", "kind": "choice", "question": "Which day?", "required": true, "options": [{ "id": "a", "label": "Thursday", "consequence": "." }, { "id": "b", "label": "Friday", "consequence": "." }] }] }),
    );
    let ask = raised["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask: {raised}")).to_owned();
    let all = member.get("read", json!({ "name": "entities.resolve", "args": { "ids": [ask] } }));
    assert_eq!(all["entities"][&ask]["kind"], "ask", "{all}");
    for (who, client) in [("open", &mut open), ("sealed", &mut inside)] {
        let seen = read(client, "entities.resolve", json!({ "ids": [ask, sealed_task] })).unwrap();
        assert!(seen["entities"].get(&ask).is_none(), "{who}: {seen}");
    }

    // At most 50 at once.
    let many: Vec<String> = (0..51).map(|n| format!("out_{n}")).collect();
    let refused = member.try_get("read", json!({ "name": "entities.resolve", "args": { "ids": many } })).unwrap_err();
    assert!(refused.to_string().contains("at most 50"), "{refused}");
}

/// Every file the hub keeps under `uploads`, but its own lists.
fn stored_files(uploads: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    let mut dirs = vec![uploads.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            if path.is_dir() {
                dirs.push(path);
            } else {
                out.push(path);
            }
        }
    }
    out
}

/// An upload told again under the same id (a lost answer, the outbox
/// sending it once more) is answered as the first time: the same file, no
/// refusal, and nothing more kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_upload_told_again_is_answered_as_the_first_time() {
    let (_scratch, hub, mut member, _t0) = start("inline-upload-again").await;
    let args = json!({ "data": base64_encode(PIXEL), "name": "pixel.png", "mime": "image/png" });
    let first = member.ask(json!({ "do": "command", "id": "upload-1", "name": "attachment.upload", "args": args }));
    assert_eq!(first["ok"], true, "{first}");
    let again = member.ask(json!({ "do": "command", "id": "upload-1", "name": "attachment.upload", "args": args }));
    assert_eq!(again["ok"], true, "told again, not refused: {again}");
    assert_eq!(again["result"]["output"], first["result"]["output"], "the same file");
    let uploads = hub.config.data.join("uploads");
    assert_eq!(stored_files(&uploads).len(), 1, "one file kept: {:?}", stored_files(&uploads));
    let index: Vec<_> = std::fs::read_dir(uploads.join(".index")).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".json")).collect();
    assert_eq!(index.len(), 1, "one id kept");
    // The same id with other bytes is a reused id, refused, and nothing
    // more is kept.
    let other = json!({ "data": base64_encode(b"not the same file"), "name": "pixel.png", "mime": "image/png" });
    let reused = member.ask(json!({ "do": "command", "id": "upload-1", "name": "attachment.upload", "args": other }));
    assert_eq!(reused["ok"], false, "{reused}");
    assert!(reused.to_string().to_lowercase().contains("reuse"), "{reused}");
    assert_eq!(stored_files(&uploads).len(), 1, "nothing more kept: {:?}", stored_files(&uploads));
    // A bad body says what is wrong with a file, never a picture.
    let refused = member.cmd("attachment.upload", json!({ "data": "not base64!", "name": "a.txt" })).unwrap_err();
    assert!(refused.to_string().contains("file's `data` is not base64"), "{refused}");
}
