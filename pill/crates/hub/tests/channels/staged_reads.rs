//! A turn's files the hub keeps, copied by the node the turn is sent to,
//! through a live hub: the member's photo, fetched by a channel's plugin
//! into the hub's uploads, goes to his assistant's turn as a file to copy
//! (`TurnMessage::staged`); that node reads it a piece at a time by the
//! grant the turn gave it, and nothing else: not an owner's file no turn of
//! the thread named, though the thread runs there, and not from another
//! node.
//!
//! The plugin is the stand-in spec-2 fixture (crates/plugin/tests/fixtures/
//! spec2). It needs `node`, as the plugin crate's tests do.
//!
//! Run with `cargo test -p pill-hub --test channels staged_reads::`.

use crate::common;

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use common::*;
use pill_plugin::manifest::Package;
use pill_proto::wire::{AttachmentPiece, HubFrame, NodeFrame, ReadAttachment, StartTurn};
use pill_proto::PluginSource;
use serde_json::{json, Value};

const PROOF: &str = "the-proof";
const MEMBER: &str = "+15550000001";

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/tests/fixtures/spec2")
}

fn post(address: &str, path: &str, body: &Value) -> u16 {
    let body = body.to_string();
    let mut stream = std::net::TcpStream::connect(address).unwrap();
    let request = format!(
        "POST {path} HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nx-proof: {PROOF}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(request.as_bytes()).unwrap();
    let mut answer = String::new();
    let _ = stream.read_to_string(&mut answer);
    answer.split_whitespace().nth(1).and_then(|code| code.parse().ok()).unwrap_or(0)
}

fn message(from: &str, id: &str, parts: Value) -> Value {
    json!({ "method": "received", "params": { "from": { "kind": "phone", "address": from }, "at": now_ms(), "id": id, "parts": parts, "transport": "rich" } })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_node_a_turn_goes_to_copies_the_files_it_names_and_nothing_else() {
    use pill_hub::attachments::{keep_bytes, Sender, Stores, NOT_STAGED, UPLOAD_MOST};
    let scratch = Scratch::new("staged-reads");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_HOOKS", "127.0.0.1:0"), ("PILL_HUB_HOOKS_URL", "https://hub.example"), ("PILL_HUB_HARNESS", "a-harness")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (laptop_id, laptop_key) = hub.pair("the laptop");
    let (server_id, server_key) = hub.pair("the server");
    let (mut laptop, _) = StandIn::welcomed(&hub.address(), &laptop_id, &laptop_key).await;
    client.get("secret", json!({ "name": "spec2/webhook", "value": PROOF }));
    let dir = fixture();
    let install = pill_hub::channels::install_of(&Package::open(&dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
    client.done("plugin.install", serde_json::to_value(&install).unwrap());
    client.done(
        "channel.add",
        json!({
            "name": "Line",
            "plugin": "dev.test.spec2",
            "assistant": true,
            "member_address": { "kind": "phone", "address": MEMBER },
            "secrets": [{ "name": "webhook", "secret_ref": "spec2/webhook" }]
        }),
    );
    let address = wait("the webhook listener", SOON, || std::fs::read_to_string(hub.data.join("hooks.addr")).ok());
    let path = "/hooks/Line";
    wait("the channel, running", SOON, || (post(&address, path, &json!({ "emit": [] })) == 200).then_some(()));

    // His photo: stored on the hub, and his assistant's turn on the laptop
    // names it as a file to copy, by the path its words name it by.
    let own = json!({ "emit": [message(MEMBER, "m-1", json!([{ "kind": "text", "text": "what is this?" }, { "kind": "image", "media_ref": "png", "mime": "image/png", "name": "IMG_0454.png" }]))] });
    assert_eq!(post(&address, path, &own), 200);
    let turn: StartTurn = laptop.until("his assistant's turn", |frame| if let HubFrame::StartTurn(turn) = frame { Some(turn.clone()) } else { None }).await;
    laptop.applied(&turn.id).await;
    let staged = turn.message.staged.first().cloned().expect("his photo, to be copied");
    assert!(turn.message.text.contains(&format!("path: {}", staged.hub_path)), "{}", turn.message.text);
    assert!(staged.hub_path.starts_with(&hub.data.join("uploads").display().to_string()), "{}", staged.hub_path);
    let thread = turn.thread.clone();

    let read = |n: u32, attachment: &pill_proto::AttachmentId| {
        NodeFrame::ReadAttachment(ReadAttachment { id: format!("r{n}"), thread: thread.clone(), attachment: attachment.clone(), variant: None, sha256: None, offset: 0, length: None })
    };
    let piece = |n: u32| move |frame: &HubFrame| match frame {
        HubFrame::AttachmentPiece(piece) if piece.id == format!("r{n}") => Some(piece.clone()),
        _ => None,
    };
    let bytes = |piece: &AttachmentPiece| pill_proto::sandbox_tunnel::b64_decode(piece.base64.as_deref().unwrap_or_default()).unwrap();

    // By the turn's grant: the whole photo, its digest the turn's.
    laptop.send(&read(1, &staged.id)).await;
    let got = laptop.until("the photo", piece(1)).await;
    assert_eq!(got.error, None, "{got:?}");
    assert_eq!((got.size, got.sha256.as_deref()), (staged.size, Some(staged.sha256.as_str())));
    assert_eq!(bytes(&got).len() as u64, staged.size);
    assert_eq!(bytes(&got), std::fs::read(&staged.hub_path).unwrap());

    // An owner's file no turn of this thread named: refused, though the
    // thread runs on the laptop and is the owner's own.
    let stores = Stores::under(&hub.data);
    let elsewhere = keep_bytes(&stores, b"%PDF-1.4 the owner's taxes", Some("taxes.pdf"), &Sender::Owner, 1_900_000_000_000, UPLOAD_MOST).unwrap();
    laptop.send(&read(2, &elsewhere.id)).await;
    let refused = laptop.until("the refusal", piece(2)).await;
    assert_eq!((refused.error.as_deref(), refused.base64.as_deref()), (Some(NOT_STAGED), None));

    // The photo from a node the turn never went to: refused.
    let (mut server, _) = StandIn::welcomed(&hub.address(), &server_id, &server_key).await;
    server.send(&read(3, &staged.id)).await;
    assert_eq!(server.until("the refusal", piece(3)).await.error.as_deref(), Some(NOT_STAGED));
    laptop.close().await;
    server.close().await;
}
