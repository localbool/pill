//! Attachments in the hub, end to end without a hub: real bytes stored by
//! content, routed into models by what they take (natively, or as a
//! descriptor with no bytes), named again by id for a send, and a path
//! outside the thread's place refused.
//!
//! And through a hub: a member's file of any size uploaded in pieces
//! (`attachment.upload` with `upload_id`), a message naming as many files
//! as it likes, and a kept file read back in pieces (`attachment.file`).
//!
//! Run with `cargo test -p pill-hub --test files attachments::`.

use crate::common;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use common::{Client, Scratch};
use pill_hub::pictures::{base64_decode, base64_encode};
use serde_json::json;

use pill_files::ingest::{ingest, IngestOptions};
use pill_hub::attachments::{outgoing, recall, remember, turn_parts, Stores};
use pill_proto::{AttachmentClass, AttachmentId, AttachmentRoute, IdGen, ImageIn, ModelInput};

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pill-hub-att-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A PNG's first bytes: enough for its type and size.
fn png(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR".to_vec();
    bytes.extend(width.to_be_bytes());
    bytes.extend(height.to_be_bytes());
    bytes.extend([8, 6, 0, 0, 0, 0, 0, 0, 0]);
    bytes.extend(std::iter::repeat_n(0u8, 64));
    bytes
}

fn glb() -> Vec<u8> {
    let mut bytes = b"glTF".to_vec();
    bytes.extend(2u32.to_le_bytes());
    bytes.extend(64u32.to_le_bytes());
    bytes.extend(std::iter::repeat_n(1u8, 52));
    bytes
}

fn store(root: &Path, bytes: &[u8], name: &str, declared: Option<&str>) -> pill_proto::AttachmentMeta {
    let id: AttachmentId = IdGen::new().id(1_800_000_000_000);
    let options = IngestOptions { uploads: root, max_bytes: 1 << 20, declared_mime: declared, name: Some(name), id, runs_at: None, allow_oversized_images: false };
    let meta = ingest(&mut &bytes[..], &options).unwrap();
    remember(root, &meta).unwrap();
    meta
}

fn vision() -> ModelInput {
    ModelInput { image: Some(ImageIn { mimes: vec!["image/png".into(), "image/jpeg".into()], max_bytes: 5 << 20, max_side: 2_000, max_count: 10 }), ..ModelInput::default() }
}

#[test]
fn stored_files_route_by_what_the_model_takes_now() {
    let dir = scratch("route");
    let stores = Stores::under(&dir);
    let shot = store(&stores.uploads, &png(1170, 2532), "shot.png", Some("image/heic"));
    let chair = store(&stores.uploads, &glb(), "chair.glb", None);
    assert_eq!((shot.class, shot.mime.as_str(), shot.declared_mime.as_deref()), (AttachmentClass::Image, "image/png", Some("image/heic")));
    assert_eq!(chair.class, AttachmentClass::Model3d);

    // Too tall for this model: a descriptor; a model that takes it: native.
    let (routes, text) = turn_parts(&[shot.clone(), chair.clone()], &vision());
    assert!(matches!(&routes[0], AttachmentRoute::Descriptor { .. }), "2532 px is over 2000: {routes:?}");
    assert!(matches!(&routes[1], AttachmentRoute::Descriptor { .. }));
    assert!(text.contains(&shot.path) && text.contains("chair.glb"), "{text}");
    let mut tall = vision();
    tall.image.as_mut().unwrap().max_side = 4_000;
    let (routes, _) = turn_parts(&[shot.clone(), chair.clone()], &tall);
    assert_eq!(routes[0], AttachmentRoute::Native { path: shot.path.clone(), mime: "image/png".into() });
    // The thread switched to a text-only model: the same files, descriptors.
    let (routes, _) = turn_parts(&[shot, chair], &ModelInput::default());
    assert!(routes.iter().all(|route| matches!(route, AttachmentRoute::Descriptor { .. })));
}

#[test]
fn a_send_names_a_file_by_id_or_by_a_path_inside_its_place() {
    let dir = scratch("send");
    let stores = Stores::under(&dir);
    let shot = store(&stores.uploads, &png(10, 10), "shot.png", None);
    assert_eq!(recall(&stores.uploads, &shot.id).as_ref(), Some(&shot));

    let place = dir.join("place");
    std::fs::create_dir_all(&place).unwrap();
    std::fs::write(place.join("model.glb"), glb()).unwrap();
    let outside = dir.join("secret.png");
    std::fs::write(&outside, png(5, 5)).unwrap();

    let named = vec![shot.id.to_string(), place.join("model.glb").display().to_string()];
    let parts = outgoing(&named, &stores, std::slice::from_ref(&place), 1_800_000_000_000).unwrap();
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0].1.path.as_deref(), Some(shot.path.as_str()));
    assert_eq!(parts[0].1.kind, pill_plugin::manifest::PartKind::Image);
    assert_eq!(parts[1].0.mime, "model/gltf-binary");
    assert_eq!(parts[1].1.kind, pill_plugin::manifest::PartKind::File);
    assert!(parts[1].1.path.as_deref().unwrap().starts_with(stores.uploads.canonicalize().unwrap().to_str().unwrap()), "what goes is the stored copy");

    let refused = outgoing(&[outside.display().to_string()], &stores, std::slice::from_ref(&place), 1).unwrap_err();
    assert!(refused.contains("not inside"), "{refused}");
    let sneaky = place.join("../secret.png").display().to_string();
    assert!(outgoing(&[sneaky], &stores, std::slice::from_ref(&place), 1).unwrap_err().contains("not inside"));
    let unknown: AttachmentId = IdGen::new().id(2);
    assert!(outgoing(&[unknown.to_string()], &stores, &[place], 1).unwrap_err().contains("not a file this hub keeps"));
}

#[test]
fn a_thread_sends_only_the_files_it_may() {
    use pill_hub::attachments::{outgoing_as, own, Sender, OWNER};
    let dir = scratch("owners");
    let stores = Stores::under(&dir);
    let mine = store(&stores.uploads, &png(10, 10), "mine.png", None);
    own(&stores.uploads, &mine.id, OWNER);
    let mayas = store(&stores.uploads, &png(11, 11), "maya.png", None);
    own(&stores.uploads, &mayas.id, "ctc_maya");
    let unowned = store(&stores.uploads, &png(12, 12), "old.png", None);
    let send = |id: &AttachmentId, sender: &Sender| outgoing_as(&[id.to_string()], &stores, &[], 1, sender).map(|parts| parts.len());

    // The owner sends any; a contact's conversation its contact's alone; a
    // thread of work the owner's alone. Another's is a file the hub does
    // not keep, as far as the sender can tell.
    for id in [&mine.id, &mayas.id, &unowned.id] {
        assert_eq!(send(id, &Sender::Owner), Ok(1));
    }
    let maya = Sender::Contact("ctc_maya".into());
    assert_eq!(send(&mayas.id, &maya), Ok(1));
    for id in [&mine.id, &unowned.id] {
        assert!(send(id, &maya).unwrap_err().contains("not a file this hub keeps"));
    }
    assert!(send(&mayas.id, &Sender::Contact("ctc_someone_else".into())).is_err());
    assert_eq!(send(&mine.id, &Sender::Work(None)), Ok(1));
    assert!(send(&mayas.id, &Sender::Work(None)).is_err());
    assert!(send(&unowned.id, &Sender::Work(None)).is_err());
}

#[test]
fn only_a_picture_in_quarantine_is_ever_shown() {
    use pill_hub::assistant::picture_in;
    let dir = scratch("shown");
    let stores = Stores::under(&dir);
    let shot = store(&stores.quarantine, &png(10, 10), "shot.png", Some("image/png"));
    let (media_type, bytes) = picture_in(&stores.quarantine, &shot.id).expect("a PNG is shown");
    assert_eq!(media_type, "image/png");
    assert!(bytes.starts_with(b"\x89PNG"));
    // An SVG said to be a PNG, and HTML: never shown inline, whatever was said.
    let svg = store(&stores.quarantine, br#"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#, "x.png", Some("image/png"));
    assert_eq!(picture_in(&stores.quarantine, &svg.id), None);
    let html = store(&stores.quarantine, b"<!doctype html><script>alert(1)</script>", "x.jpg", Some("image/jpeg"));
    assert_eq!(picture_in(&stores.quarantine, &html.id), None);
    // Kept elsewhere (uploads), or never kept: not shown from quarantine.
    let elsewhere = store(&stores.uploads, &png(10, 10), "up.png", None);
    assert_eq!(picture_in(&stores.quarantine, &elsewhere.id), None);
    let unknown: AttachmentId = IdGen::new().id(3);
    assert_eq!(picture_in(&stores.quarantine, &unknown), None);
}

/// A hub of its own, and its member.
async fn a_hub(name: &str) -> (Scratch, pill_hub::Hub, Client) {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(pill_hub::ManualClock::at(1_900_000_000_000));
    let mut config = pill_hub::Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = pill_hub::Hub::start(config, clock.clone()).await.unwrap();
    let member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    (scratch, hub, member)
}

/// A file past 25 MiB goes up in pieces, each answered `done` until the
/// last, which is answered with the file kept whole; the record hears of
/// it once. A piece out of place, a bad id, a piece told again, and the
/// old way in one piece: each as it should be. It is read back in pieces,
/// and a message names it with many more.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_large_file_goes_up_in_pieces_and_comes_back_in_pieces() {
    let (_scratch, hub, mut member) = a_hub("att-pieces").await;
    let whole: Vec<u8> = b"%PDF-1.4\n".iter().copied().chain((0..(26u32 << 20)).map(|n| (n % 241) as u8)).collect();
    let piece = 6 << 20;
    let chunks: Vec<&[u8]> = whole.chunks(piece).collect();
    let mut kept = serde_json::Value::Null;
    let mut last_args = serde_json::Value::Null;
    for (n, chunk) in chunks.iter().enumerate() {
        let last = n + 1 == chunks.len();
        let args = json!({ "data": base64_encode(chunk), "name": "report.pdf", "upload_id": "up_1-report", "offset": n * piece, "done": last });
        let answer = member.ask(json!({ "do": "command", "id": format!("piece-{n}"), "name": "attachment.upload", "args": args }));
        assert_eq!(answer["ok"], true, "piece {n}: {answer}");
        if last {
            kept = answer["result"]["output"].clone();
            last_args = args;
        } else {
            assert_eq!(answer["result"]["output"]["kind"], "done", "piece {n}: {answer}");
            // Told again (its answer lost): taken as it was.
            if n == 1 {
                let again = member.ask(json!({ "do": "command", "id": format!("piece-{n}-again"), "name": "attachment.upload", "args": args }));
                assert_eq!(again["ok"], true, "{again}");
                // Out of place: told where to go on from.
                let wrong = json!({ "data": base64_encode(b"xx"), "upload_id": "up_1-report", "offset": 3, "done": false });
                let refused = member.cmd("attachment.upload", wrong).unwrap_err();
                assert!(refused.to_string().contains(&format!("from offset {}", 2 * piece)), "{refused}");
            }
        }
    }
    assert_eq!(kept["kind"], "attachment", "{kept}");
    assert_eq!(kept["size"].as_u64(), Some(whole.len() as u64));
    assert!(kept["size"].as_u64().unwrap() > pill_hub::attachments::UPLOAD_MOST);
    assert_eq!((kept["name"].as_str(), kept["mime"].as_str()), (Some("report.pdf"), Some("application/pdf")));
    let id = kept["id"].as_str().unwrap().to_owned();
    let uploads = hub.config.data.join("uploads");
    assert!(std::fs::read_dir(uploads.join(pill_hub::attachments::STAGING)).unwrap().next().is_none(), "no pieces left behind");
    let indexed = || std::fs::read_dir(uploads.join(".index")).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".json")).count();
    let before = indexed();
    // The last piece told again under its own id (a lost answer): the
    // record's first answer, and nothing more kept.
    let last_n = chunks.len() - 1;
    let again = member.ask(json!({ "do": "command", "id": format!("piece-{last_n}"), "name": "attachment.upload", "args": last_args }));
    assert_eq!(again["ok"], true, "{again}");
    assert_eq!(again["result"]["output"], kept, "the same file");
    assert_eq!(indexed(), before, "nothing more kept");
    // A file past 25 MiB in one piece: told to send it in pieces.
    let refused = member.cmd("attachment.upload", json!({ "data": base64_encode(&whole), "name": "report.pdf" })).unwrap_err();
    assert!(refused.to_string().contains("send a larger file in pieces"), "{refused}");
    assert_eq!(indexed(), before, "nothing kept");

    // Read back whole: too large, told to read in pieces.
    let whole_read = member.try_get("read", json!({ "name": "attachment.file", "args": { "attachment": id } })).unwrap_err();
    assert!(whole_read.to_string().contains("in pieces"), "{whole_read}");
    let mut back = Vec::new();
    loop {
        let got = member.get("read", json!({ "name": "attachment.file", "args": { "attachment": id, "offset": back.len(), "length": 4 << 20 } }));
        assert_eq!(got["size"].as_u64(), Some(whole.len() as u64), "{got}");
        assert_eq!(got["offset"].as_u64(), Some(back.len() as u64));
        back.extend(base64_decode(got["bytes_b64"].as_str().unwrap()).unwrap());
        if got["eof"] == true {
            break;
        }
    }
    assert!(back == whole, "the pieces read back are the file");

    // Bad ids, an offset left out, and pieces of nothing: refused.
    for bad in ["../etc", "a/b", "", "x.y"] {
        let refused = member.cmd("attachment.upload", json!({ "data": base64_encode(b"x"), "upload_id": bad, "offset": 0 })).unwrap_err();
        assert!(refused.to_string().contains("upload_id"), "{bad:?}: {refused}");
    }
    let refused = member.cmd("attachment.upload", json!({ "data": base64_encode(b"x"), "upload_id": "no-offset" })).unwrap_err();
    assert!(refused.to_string().contains("offset"), "{refused}");
    let refused = member.cmd("attachment.upload", json!({ "data": "", "upload_id": "nothing", "offset": 0, "done": true })).unwrap_err();
    assert!(refused.to_string().contains("empty"), "{refused}");
    let refused = member.cmd("attachment.upload", json!({ "data": base64_encode(b"x"), "offset": 0 })).unwrap_err();
    assert!(refused.to_string().contains("upload_id"), "{refused}");

    // In one piece, as before.
    let small = member.done("attachment.upload", json!({ "data": base64_encode(b"%PDF-1.4 small"), "name": "small.pdf" }));
    assert_eq!(small["output"]["kind"], "attachment", "{small}");

    // A message names as many files as it likes: twenty, inline and listed.
    let mut ids = vec![id.clone(), small["output"]["id"].as_str().unwrap().to_owned()];
    for n in 0..18 {
        let one = member.done("attachment.upload", json!({ "data": base64_encode(format!("%PDF-1.4 file {n}").as_bytes()), "name": format!("f{n}.pdf") }));
        ids.push(one["output"]["id"].as_str().unwrap().to_owned());
    }
    let project = member.created("project.create", json!({ "name": "Docs" }));
    let to = member.created("thread.create", json!({ "project": project, "title": "Read these" }));
    let inline: String = ids[10..].iter().map(|id| format!("[[pill:att:{id}:f.pdf]] ")).collect();
    member.done("thread.send_attached", json!({ "thread": to, "text": format!("All of them {inline}"), "attachments": ids[..10] }));
    let at = to.clone();
    let row = hub.record.read(move |store| store.find::<pill_proto::Thread>(&at)).await.unwrap().unwrap();
    assert_eq!(row.queued.last().expect("queued").attachments.len(), 20);
    hub.stop().await;
}
