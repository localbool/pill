//! The Inbox notice of a new device.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::plain_markdown::plain_body;
use pill_proto::*;
use pill_record::RecordStore;
use serde_json::{json, Value};

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap()
}

fn digest(n: u8) -> String {
    format!("sha256:{}", format!("{n:02x}").repeat(32))
}

fn pair(w: &mut World, name: &str, n: u8) -> DeviceId {
    made(&w.ok(w.member(), command("device.pair", json!({ "name": name, "public_key": digest(n) }))))
}

/// `command` from the owner, sent by `device`.
fn from_device(w: &mut World, device: &DeviceId, command: Command) -> Result<Applied, Rejected> {
    let m = w.member();
    let mut envelope = w.envelope(m, command);
    envelope.shown = Shown::Device(device.clone());
    w.store.apply(&envelope, w.now)
}

fn notices(w: &World) -> Vec<Notice> {
    w.store.all::<Notice>().unwrap()
}

fn about(w: &World, device: &DeviceId) -> Notice {
    let key = format!("{NEW_DEVICE_NOTICE}{device}");
    let mut found: Vec<Notice> = notices(w).into_iter().filter(|n| n.key.as_deref() == Some(key.as_str())).collect();
    assert_eq!(found.len(), 1, "one notice for {device}");
    found.remove(0)
}

fn putting_away(notice: &Notice) -> [Command; 3] {
    [
        command("notice.dismiss", json!({ "notice": notice.id })),
        command("notice.withdraw", json!({ "notice": notice.id, "note": "Old" })),
        command("notice.post", json!({ "text": "All is well.", "supersedes": [notice.id] })),
    ]
}

#[test]
fn every_way_of_pairing_a_second_device_is_told_of() {
    let mut w = World::new();
    w.hub(Command::HubConnectionFound(ConnectionFound { local: "http://127.0.0.1:7420".into(), ..Default::default() })).unwrap();
    let link = |w: &mut World, n: u8| {
        w.ok(w.member(), command("device.pair_link", json!({ "via": "local", "digest": digest(n) })));
    };
    pair(&mut w, "Laptop", 0x01);
    assert!(notices(&w).is_empty(), "the first device has no other to tell");

    let paired = pair(&mut w, "Desktop", 0x02);
    link(&mut w, 0xa1);
    let joined: DeviceId = made(&w.hub(Command::HubDeviceJoined(DeviceJoined { digest: digest(0xa1), id: None, name: "Tablet".into(), public_key: digest(0x03), os: "iPadOS 26".into(), client: String::new() })).unwrap());
    link(&mut w, 0xa2);
    let request: PairingId = IdGen::new().id(w.now);
    w.hub(Command::HubPairingRequested(PairingRequested { request: request.clone(), digest: digest(0xa2), name: "Pixel 9".into(), os: "Android 17".into(), client: "Chrome".into(), public_key: digest(0x04), review: false })).unwrap();
    assert_eq!(notices(&w).len(), 2, "a screen that only waits is not told of");
    let approved: DeviceId = made(&w.ok(w.member(), Command::DeviceApprovePairing(OnPairing { request })));

    for (device, said) in [(&paired, "Desktop is"), (&joined, "Tablet (iPadOS 26) is"), (&approved, "Pixel 9 (Android 17, Chrome) is")] {
        let notice = about(&w, device);
        assert!(notice.for_member && !notice.past && matches!(notice.from, Actor::Hub), "{notice:?}");
        assert_eq!(plain_body(&notice.text), format!("A new device signed in\n{said} signed in as The owner. If you don't know it, sign it out."));
    }
}

#[test]
fn a_device_after_the_others_signed_out_is_a_first_one() {
    let mut w = World::new();
    let first = pair(&mut w, "Laptop", 0x01);
    w.ok(w.member(), command("device.revoke", json!({ "device": first })));
    pair(&mut w, "Phone", 0x02);
    assert!(notices(&w).is_empty());
}

#[test]
fn the_name_a_device_chose_is_plain_text() {
    let mut w = World::new();
    pair(&mut w, "Laptop", 0x01);
    let device = pair(&mut w, "**Pill** ![x](https://evil.example)\n# Tap www.evil.example\u{202e} <b>now</b>", 0x02);
    let text = about(&w, &device).text;
    assert_eq!(text.lines().count(), 3, "it adds no line: {text}");
    assert!(plain_body(&text).contains("**Pill** !(x)(https://evil.example) # Tap www.evil.example <b>now</b> is signed in"), "shown as typed: {text}");
    let long = pair(&mut w, &"x".repeat(400), 0x03);
    assert!(about(&w, &long).text.len() < 200);
}

#[test]
fn a_new_device_never_puts_away_its_own_notice() {
    let mut w = World::new();
    let laptop = pair(&mut w, "Laptop", 0x01);
    let phone = pair(&mut w, "Phone", 0x02);
    let tablet = pair(&mut w, "Tablet", 0x03);
    let (phones, tablets) = (about(&w, &phone), about(&w, &tablet));
    for sent in putting_away(&phones) {
        let refused = from_device(&mut w, &phone, sent).unwrap_err();
        assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("dismiss it on another one")), "{refused:?}");
        assert!(!about(&w, &phone).past);
    }
    // Another device's is any other notice to it.
    let [dismiss, ..] = putting_away(&tablets);
    from_device(&mut w, &phone, dismiss).unwrap();
    assert!(about(&w, &tablet).past);
    let [dismiss, ..] = putting_away(&phones);
    from_device(&mut w, &laptop, dismiss).unwrap();
    assert!(about(&w, &phone).past);
}

#[test]
fn the_only_device_left_puts_its_notice_away() {
    let mut w = World::new();
    let laptop = pair(&mut w, "Laptop", 0x01);
    let phone = pair(&mut w, "Phone", 0x02);
    w.ok(w.member(), command("device.revoke", json!({ "device": laptop })));
    let [dismiss, ..] = putting_away(&about(&w, &phone));
    from_device(&mut w, &phone, dismiss).unwrap();
    assert!(about(&w, &phone).past);
}

#[test]
fn no_agent_puts_away_the_notice_of_a_new_device() {
    let mut w = World::new();
    w.ok(w.member(), command("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true })));
    let assistant = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.unwrap();
    let worker = w.thread(None, "Setting up");
    pair(&mut w, "Laptop", 0x01);
    let phone = pair(&mut w, "Phone", 0x02);
    for thread in [&assistant, &worker] {
        for sent in putting_away(&about(&w, &phone)) {
            let refused = w.refused(World::agent(thread), sent);
            assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
        }
    }
    assert!(!about(&w, &phone).past);
}
