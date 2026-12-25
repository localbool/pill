//! VC-1: typed vault secrets end to end on the hub. The owner keeps a card,
//! a TOTP key or a password (`secret.save`, `pill-hub vault-import`); the
//! hub checks it for its kind (a card's number by Luhn), seals it in
//! `keys.db` and tells only its safe metadata (`secrets.list`: brand, last
//! four, expiry). A thread uses a card only on a blanket grant
//! (`secret.set_policy`, the owner's alone) or an approved `spend` naming
//! it (`secret.card_fill`); a TOTP key gives its code, never its seed
//! (`secret.totp_code`); and a one-use E2EE form link
//! (`secret.intake_link`) takes a secret once, its token kept as a digest
//! alone, spent on submit, and tried at most ten times a minute when bad.
//!
//! Run with `cargo test -p pill-hub --test vault_cards`.

mod common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::vault::{SecretIntake, SecretKind};
use pill_proto::{Actor, Applied, Command, Envelope, MemberId, Rejected, ThreadId};
use serde_json::{json, Value};

const MASTER: &str = "0101010101010101010101010101010101010101010101010101010101010101";
const T0: i64 = 1_900_000_000_000;
const PAN: &str = "4242424242424242";
const CARD: &str = r#"{"cardholder":"A Member","number":"4242 4242 4242 4242","exp_month":12,"exp_year":2030,"cvv":"987"}"#;
/// "12345678901234567890" in base32 (RFC 6238's SHA-1 seed).
const SEED: &str = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

struct Hubbed {
    hub: Hub,
    owner: MemberId,
    clock: Arc<ManualClock>,
    data: std::path::PathBuf,
    _scratch: Scratch,
}

async fn start_hub(name: &str) -> Hubbed {
    start_hub_on(name, |_| {}).await
}

/// A hub started on a new record `seed` was given to change first.
async fn start_hub_on(name: &str, seed: impl FnOnce(&std::path::Path)) -> Hubbed {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.master_key = Some(pill_hub::keys::Kek::from_hex(MASTER).unwrap());
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    seed(&config.record_path());
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    Hubbed { hub, owner, clock, data, _scratch: scratch }
}

/// A hub with a second member, Bea, who is not its owner.
async fn start_hub_with_bea(name: &str) -> (Hubbed, MemberId) {
    use pill_proto::{IdGen, Member, MemberRole, Revision};
    let bea: MemberId = IdGen::new().id(2);
    let row = Member { id: bea.clone(), name: "Bea".into(), role: MemberRole::Member, revoked: false, whats_new_seen: None, ui_prefs: None, notification_prefs: None, in_app_read_at: None, rev: Revision(1), created_rev: Revision(1) };
    let h = start_hub_on(name, |record| {
        let db = rusqlite::Connection::open(record).unwrap();
        db.execute("INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) VALUES (?1, 1, 1, 0, ?2, 0)", rusqlite::params![row.id.as_str(), serde_json::to_string(&row).unwrap()]).unwrap();
    })
    .await;
    (h, bea)
}

impl Hubbed {
    fn member(&self) -> Actor {
        Actor::Member { member: self.owner.clone() }
    }

    async fn feed(&self, id: &str, name: &str, args: Value) -> Result<Applied, Rejected> {
        let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"));
        self.hub.way.apply(Envelope::new(id.to_owned(), self.member(), command)).await
    }

    async fn send(&self, name: &str, args: Value) -> Result<Applied, Rejected> {
        self.hub.way.send(self.member(), None, name, args, vec![]).await
    }

    fn client(&self) -> Client {
        Client::connect(&self.hub.config.socket, json!({ "kind": "member", "member": self.owner.to_string(), "key": self.hub.keys.local_key() }))
    }

    fn thread(&self, thread: &str) -> Client {
        connect_thread(&self.hub, &ThreadId::parse(thread).unwrap(), T0)
    }

    /// The owner's machine `NODE`, paired and never connected: a fill let
    /// through gets as far as finding it away.
    fn paired_away(&self) -> &'static str {
        self.client().done("node.pair", json!({ "id": NODE, "name": "A MacBook", "public_key": pill_hub::keys::digest(&format!("key-of-{NODE}")) }));
        NODE
    }

    async fn save_card(&self, name: &str) -> Value {
        let applied = self.feed(&format!("save-{name}"), "secret.save", json!({ "name": name, "kind": "card", "label": "Travel card", "value": CARD })).await.expect("kept");
        serde_json::to_value(&applied.output).unwrap()
    }

    fn intake(&self) -> pill_hub::secret_intake::Intake {
        pill_hub::secret_intake::Intake::new(self.hub.way.clone())
    }
}

fn on_disk(data: &std::path::Path, value: &str) -> Vec<String> {
    fn walk(dir: &std::path::Path, value: &[u8], found: &mut Vec<String>) {
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, value, found);
            } else if std::fs::read(&path).is_ok_and(|bytes| bytes.windows(value.len()).any(|w| w == value)) {
                found.push(path.display().to_string());
            }
        }
    }
    let mut found = Vec::new();
    walk(data, value.as_bytes(), &mut found);
    found
}

fn listed(list: &Value, name: &str) -> Value {
    list["secrets"].as_array().unwrap().iter().find(|s| s["name"] == name).cloned().unwrap_or(Value::Null)
}

/// The token a link's URL carries after `#...&t=`.
fn token_of(url: &str) -> String {
    url.split("&t=").nth(1).expect("a token in the link").to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_card_is_kept_sealed_and_told_by_its_metadata_alone() {
    let h = start_hub("vault-card-save").await;
    let kept = h.save_card("TRAVEL_CARD").await;
    assert_eq!(kept["kind"], "secret_kept", "{kept}");
    assert_eq!(kept["secret_kind"], "card");
    assert_eq!(kept["meta"], json!({ "brand": "visa", "last4": "4242", "exp_month": 12, "exp_year": 2030, "cardholder": "A Member" }));
    assert!(!kept.to_string().contains(PAN) && !kept.to_string().contains("987"), "{kept}");

    // Listed with its kind, label and metadata, never a value; a plain
    // secret beside it is listed as it always was.
    h.hub.keys.put_secret("PLAIN", "plain-value-0123456789", T0).unwrap();
    let list = h.client().get("read", json!({ "name": "secrets.list" }));
    let card = listed(&list, "TRAVEL_CARD");
    assert_eq!((card["kind"].as_str(), card["label"].as_str(), card["meta"]["last4"].as_str()), (Some("card"), Some("Travel card"), Some("4242")), "{list}");
    assert_eq!(listed(&list, "PLAIN").as_object().unwrap().keys().cloned().collect::<Vec<_>>(), ["name", "version"], "{list}");
    assert!(!list.to_string().contains(PAN), "{list}");

    // Kept again only when the owner says `replace`; a bad number never.
    let again = h.feed("save-again", "secret.save", json!({ "name": "TRAVEL_CARD", "kind": "card", "value": CARD })).await;
    assert!(matches!(again, Err(Rejected::SecretExists { .. })), "{again:?}");
    let bad = h.feed("save-bad", "secret.save", json!({ "name": "BAD_CARD", "kind": "card", "value": CARD.replace("4242 4242 4242 4242", "4242 4242 4242 4241") })).await;
    let bad = format!("{bad:?}");
    assert!(bad.contains("Luhn") && !bad.contains("424242424242424"), "{bad}");
    let replaced = h.feed("save-replace", "secret.save", json!({ "name": "TRAVEL_CARD", "kind": "card", "value": CARD, "replace": true })).await.expect("replaced");
    assert!(matches!(replaced.output, pill_proto::Output::SecretKept { version: 2, .. }), "{:?}", replaced.output);

    h.hub.stop().await;
    for value in [PAN, "4242 4242 4242 4242", "\"987\""] {
        assert_eq!(on_disk(&h.data, value), Vec::<String>::new(), "{value} is in plain on disk");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_vault_is_the_owners_alone() {
    let h = start_hub("vault-owner-only").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Trips" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Book a flight" }));
    h.save_card("TRAVEL_CARD").await;
    let mut agent = h.thread(&thread);
    for (name, args) in [
        ("secret.save", json!({ "name": "MINE", "kind": "api_key", "value": "sk-0123456789" })),
        ("secret.delete", json!({ "name": "TRAVEL_CARD" })),
        ("secret.set_policy", json!({ "secret": "TRAVEL_CARD", "projects": { project.as_str(): { "mode": "blanket" } } })),
    ] {
        assert!(agent.cmd(name, args).is_err(), "a thread sent {name}");
    }
    let thread_actor = Actor::Thread { thread: ThreadId::parse(&thread).unwrap() };
    let refused = h.hub.way.apply(Envelope::new("t-save", thread_actor, Command::SecretDelete(pill_proto::vault::SecretDelete { name: "TRAVEL_CARD".into(), settings_token: None }))).await;
    assert!(matches!(refused, Err(Rejected::NotAllowed { .. })), "{refused:?}");
    assert!(h.hub.keys.secret_typed("TRAVEL_CARD").is_some(), "still kept");

    // The owner grants and lets go; the policy goes with the secret.
    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD", "channels_may_approve": true, "projects": { project.as_str(): { "mode": "blanket", "max_amount_minor": 50000, "currency": "EUR" } } }))
        .await
        .expect("granted");
    let ws = h.client().get("row", json!({ "kind": "workspace", "id": "workspace" }));
    assert_eq!(ws["row"]["vault_policies"][0]["secret"], "TRAVEL_CARD", "{ws}");
    let deleted = h.send("secret.delete", json!({ "name": "TRAVEL_CARD" })).await.expect("deleted");
    assert!(matches!(deleted.output, pill_proto::Output::SecretDeleted { gone: true, .. }));
    let ws = h.client().get("row", json!({ "kind": "workspace", "id": "workspace" }));
    assert!(ws["row"].get("vault_policies").is_none(), "{ws}");
    assert!(h.hub.keys.secret_typed("TRAVEL_CARD").is_none());
    h.hub.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_totp_key_gives_its_code_never_its_seed() {
    let h = start_hub("vault-totp").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Ops" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Sign in" }));
    let uri = format!("otpauth://totp/Example:ops%40example.com?secret={SEED}&issuer=Example");
    h.send("secret.save", json!({ "name": "OPS_TOTP", "kind": "totp", "value": uri })).await.expect("kept");
    let mut agent = h.thread(&thread);
    let code = agent.cmd("secret.totp_code", json!({ "name": "OPS_TOTP" })).expect("a code");
    // RFC 6238 with the SHA-1 seed at 1_900_000_000 s.
    assert_eq!((code["output"]["code"].as_str(), code["output"]["valid_for_secs"].as_u64()), (Some("700670"), Some(20)), "{code}");
    assert!(!code.to_string().contains(SEED), "{code}");
    // Asked of a card, refused.
    h.save_card("TRAVEL_CARD").await;
    assert!(agent.cmd("secret.totp_code", json!({ "name": "TRAVEL_CARD" })).is_err());
    h.hub.stop().await;
    assert_eq!(on_disk(&h.data, SEED), Vec::<String>::new(), "the seed is in plain on disk");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_card_is_filled_only_on_a_grant_or_an_approved_spend_naming_it() {
    let h = start_hub("vault-card-fill").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Trips" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Book a flight" }));
    h.save_card("TRAVEL_CARD").await;
    let mut agent = h.thread(&thread);
    let node = h.paired_away();
    let fill = json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": node, "target": "T1" });

    // No grant, no ask: refused, and told how to ask.
    let refused = agent.cmd("secret.card_fill", fill.clone()).expect_err("refused");
    assert!(refused.to_string().contains("spend"), "{refused}");

    // An approved spend naming the card, raised by the thread: the hub
    // goes on to the machine (away here, so it says so), never a value.
    let raised = agent
        .cmd(
            "ask.raise",
            json!({
                "title": "Pay for the flight",
                "context": "The flight is held for 20 minutes.",
                "parts": [{ "id": "pay", "kind": "spend", "vendor": "An airline", "item": "A flight", "amount": 25000, "currency": "EUR", "how_often": "once", "card": "TRAVEL_CARD" }]
            }),
        )
        .expect("raised");
    let ask = raised["output"]["ask"]["id"].as_str().unwrap().to_owned();
    let unanswered = agent.cmd("secret.card_fill", json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": node, "target": "T1", "ask": ask })).expect_err("not approved yet");
    assert!(unanswered.to_string().contains("spend"), "{unanswered}");
    h.send("ask.answer", json!({ "ask": ask, "part": "pay", "value": { "kind": "yes" }, "through": "the app" })).await.expect("approved");
    let approved = agent.cmd("secret.card_fill", json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": node, "target": "T1", "ask": ask })).expect_err("the machine is away");
    assert!(approved.to_string().contains("that machine is away") && !approved.to_string().contains(PAN), "{approved}");

    // A blanket grant to the project: the same, with no ask.
    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD", "projects": { project.as_str(): { "mode": "blanket" } } })).await.expect("granted");
    let granted = agent.cmd("secret.card_fill", fill.clone()).expect_err("the machine is away");
    assert!(granted.to_string().contains("that machine is away"), "{granted}");

    // A thread of another project has neither.
    let other = member.created("project.create", json!({ "name": "Other" }));
    let elsewhere = member.created("thread.create", json!({ "project": other, "title": "Elsewhere" }));
    let refused = h.thread(&elsewhere).cmd("secret.card_fill", json!({ "card": "TRAVEL_CARD", "field": "card_cvv", "node": node, "target": "T1", "ask": ask })).expect_err("refused");
    assert!(refused.to_string().contains("spend"), "{refused}");
    h.hub.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_intake_link_takes_one_secret_once() {
    let h = start_hub("vault-intake").await;
    let link = h.send("secret.intake_link", json!({ "name": "TRAVEL_CARD", "secret_kind": "card", "label": "Travel card", "what": "The card for travel bookings" })).await.expect("a link");
    let pill_proto::Output::SecretIntakeLink { url, name, expires_at } = link.output else { panic!("{:?}", link.output) };
    assert_eq!(name, "TRAVEL_CARD");
    assert_eq!(expires_at, T0 + 15 * 60 * 1000, "15 minutes by default");
    let token = token_of(&url);
    assert!(token.starts_with("sit_") && token.len() == 4 + 64, "{url}");
    // Its token is kept as a digest alone.
    assert_eq!(on_disk(&h.data, &token), Vec::<String>::new());

    let intake = h.intake();
    let spec = intake.answer(SecretIntake::GetSpec { token: token.clone(), hub_key: None }, None).await;
    assert!(spec.ok, "{spec:?}");
    let spec = spec.spec.unwrap();
    assert_eq!((spec.name.as_str(), spec.secret_kind, spec.label.as_deref()), ("TRAVEL_CARD", SecretKind::Card, Some("Travel card")));

    // A typo leaves the link good; a link of another hub is refused.
    let typo = intake.answer(SecretIntake::Submit { token: token.clone(), hub_key: None, label: None, payload: json!({ "number": "4242424242424241", "exp_month": 12, "exp_year": 2030, "cvv": "987" }), deny: false, use_recovery_key: false }, None).await;
    assert!(!typo.ok && typo.error.as_deref().is_some_and(|e| e.contains("Luhn")), "{typo:?}");
    let elsewhere = intake.answer(SecretIntake::GetSpec { token: token.clone(), hub_key: Some("hpk_another".into()) }, None).await;
    assert!(!elsewhere.ok, "{elsewhere:?}");

    let payload: Value = serde_json::from_str(CARD).unwrap();
    let kept = intake.answer(SecretIntake::Submit { token: token.clone(), hub_key: None, label: None, payload: payload.clone(), deny: false, use_recovery_key: false }, None).await;
    assert!(kept.ok, "{kept:?}");
    let kept = kept.kept.unwrap();
    assert_eq!((kept.name.as_str(), kept.kind, kept.meta.as_ref().map(|m| m["last4"].clone())), ("TRAVEL_CARD", SecretKind::Card, Some(json!("4242"))));
    assert_eq!(h.hub.keys.secret_owner("TRAVEL_CARD").map(|o| o.said()).as_deref(), Some("workspace"));

    // Spent: the same token is good for nothing more.
    let again = intake.answer(SecretIntake::Submit { token: token.clone(), hub_key: None, label: None, payload, deny: false, use_recovery_key: false }, None).await;
    assert_eq!(again.error.as_deref(), Some(pill_hub::secret_intake::EXPIRED));
    let spec_again = intake.answer(SecretIntake::GetSpec { token, hub_key: None }, None).await;
    assert!(!spec_again.ok);
    h.hub.stop().await;
    assert_eq!(on_disk(&h.data, PAN), Vec::<String>::new(), "the number is in plain on disk");
}

/// The form says whom the secret goes to: the assistant, by the name and
/// picture the workspace gives it, read as the link is opened.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_form_names_the_assistant_and_shows_its_picture() {
    use pill_hub::pictures::{base64_decode, base64_encode, Pictures};
    use pill_proto::vault::SECRET_INTAKE_PICTURE_MOST;
    let h = start_hub("vault-intake-assistant").await;
    let mut member = h.client();
    let link = h.send("secret.intake_link", json!({ "name": "AN_API_KEY", "secret_kind": "api_key" })).await.expect("a link");
    let pill_proto::Output::SecretIntakeLink { url, .. } = link.output else { unreachable!() };
    let token = token_of(&url);
    let intake = h.intake();
    let shown = || async {
        let got = intake.answer(SecretIntake::GetSpec { token: token.clone(), hub_key: None }, None).await;
        let spec = got.spec.unwrap_or_else(|| panic!("no spec: {:?}", got.error));
        (spec.assistant_name, spec.assistant_picture)
    };

    // Named by the member or not, it has a name; no picture until one is set.
    assert_eq!(shown().await, (Some(pill_proto::settings::DEFAULT_ASSISTANT_NAME.to_owned()), None));
    member.done("workspace.name_assistant", json!({ "name": "Atlas" }));
    assert_eq!(shown().await, (Some("Atlas".to_owned()), None));

    // A picture as large as is sent, whole; one byte more is left out.
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    png.resize(SECRET_INTAKE_PICTURE_MOST, 7);
    let set = |member: &mut Client, bytes: &[u8]| {
        member.done("picture.upload", json!({ "data": base64_encode(bytes) }));
        member.done("workspace.set_assistant_picture", json!({ "picture": Pictures::at_of(bytes) }));
    };
    set(&mut member, &png);
    let (name, picture) = shown().await;
    assert_eq!(name.as_deref(), Some("Atlas"));
    let picture = picture.expect("a picture");
    assert!(base64_decode(picture.strip_prefix("data:image/png;base64,").expect("a PNG")).unwrap() == png, "the picture's own bytes");
    png.push(7);
    set(&mut member, &png);
    assert_eq!(shown().await, (Some("Atlas".to_owned()), None), "too large for the line");

    // A small one again, of another type; then gone from the disk.
    let gif = b"GIF89a a picture";
    set(&mut member, gif);
    assert_eq!(shown().await.1, Some(format!("data:image/gif;base64,{}", base64_encode(gif))));
    std::fs::remove_file(h.data.join("pictures").join(&Pictures::at_of(gif)["sha256:".len()..])).unwrap();
    assert_eq!(shown().await, (Some("Atlas".to_owned()), None), "not kept any more");
    h.hub.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_intake_link_answers_its_asks_secret_part() {
    let h = start_hub("vault-intake-ask").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Trips" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Book a flight" }));
    let mut agent = h.thread(&thread);
    let raised = agent
        .cmd(
            "ask.raise",
            json!({
                "title": "A card for bookings",
                "context": "Bookings need a card and none is kept.",
                "parts": [{ "id": "card", "kind": "secret", "name": "BOOKING_CARD", "what": "The card bookings are paid with", "secret_kind": "card", "label": "Booking card" }]
            }),
        )
        .expect("raised");
    let ask = raised["output"]["ask"]["id"].as_str().unwrap().to_owned();
    // The thread makes the link for its own ask, as it would to send it
    // to the owner on a channel.
    let link = agent.cmd("secret.intake_link", json!({ "ask": ask, "part": "card" })).expect("a link");
    let token = token_of(link["output"]["url"].as_str().unwrap());
    let kept = h.intake().answer(SecretIntake::Submit { token, hub_key: None, label: None, payload: serde_json::from_str(CARD).unwrap(), deny: false, use_recovery_key: false }, None).await;
    assert!(kept.ok, "{kept:?}");
    let row = member.get("row", json!({ "kind": "ask", "id": ask }));
    assert_eq!(row["row"]["parts"][0]["answer"]["value"]["kept"], "BOOKING_CARD", "{row}");
    assert!(!row.to_string().contains(PAN), "{row}");
    let typed = h.hub.keys.secret_typed("BOOKING_CARD").expect("kept");
    assert_eq!((typed.kind, typed.label.as_deref()), (SecretKind::Card, Some("Booking card")));
    assert_eq!(h.hub.keys.secret_owner("BOOKING_CARD").map(|o| o.said()), Some(format!("project:{project}")));
    h.hub.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_typed_part_takes_a_saved_secret_only_of_its_own_kind() {
    let h = start_hub("vault-saved-kind").await;
    h.send("secret.save", json!({ "name": "A_PASSWORD", "kind": "password", "value": r#"{"username":"me","password":"hunter2-0123456789"}"# })).await.expect("kept");
    h.save_card("TRAVEL_CARD").await;
    let raised = h
        .send("ask.raise", json!({ "title": "A card", "parts": [{ "id": "card", "kind": "secret", "name": "BOOKING_CARD", "what": "The card bookings are paid with", "secret_kind": "card" }] }))
        .await
        .expect("raised");
    let pill_proto::Output::Raised { ask } = raised.output else { unreachable!() };
    let saved = |name: &str| json!({ "ask": ask.id, "part": "card", "value": { "kind": "given", "saved": name }, "through": "the app" });
    let wrong = h.feed("pick-wrong", "ask.answer", saved("A_PASSWORD")).await;
    assert!(format!("{wrong:?}").contains("card"), "{wrong:?}");
    h.feed("pick-card", "ask.answer", saved("TRAVEL_CARD")).await.expect("a card picks a card");
    h.hub.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bad_tokens_are_tried_ten_times_a_minute_per_peer() {
    let h = start_hub("vault-intake-tries").await;
    let link = h.send("secret.intake_link", json!({ "name": "AN_API_KEY", "secret_kind": "api_key" })).await.expect("a link");
    let pill_proto::Output::SecretIntakeLink { url, .. } = link.output else { unreachable!() };
    let good = token_of(&url);
    let intake = h.intake();
    let noisy = || Some("203.0.113.9".to_owned());
    for n in 0..10 {
        let made_up = format!("sit_{n:064x}");
        let refused = intake.answer(SecretIntake::GetSpec { token: made_up, hub_key: None }, noisy()).await;
        assert_eq!(refused.error.as_deref(), Some(pill_hub::secret_intake::EXPIRED), "{n}");
    }
    // Shut for the minute for that peer: even a good token is turned away
    // unread...
    let shut = intake.answer(SecretIntake::GetSpec { token: good.clone(), hub_key: None }, noisy()).await;
    assert_eq!(shut.error.as_deref(), Some(pill_hub::secret_intake::TOO_MANY));
    // ...while the owner's own screen, elsewhere, still opens his link.
    let own = intake.answer(SecretIntake::GetSpec { token: good, hub_key: None }, Some("198.51.100.7".to_owned())).await;
    assert!(own.ok, "{own:?}");
    h.hub.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn typed_secret_parts_are_checked_when_raised() {
    let h = start_hub("vault-typed-parts").await;
    for (part, why) in [
        (json!({ "kind": "secret", "name": "X", "what": "x", "secret_kind": "custom" }), "fields"),
        (json!({ "kind": "secret", "name": "X", "what": "x", "fields": [{ "key": "pin", "label": "PIN" }] }), "custom"),
        (json!({ "kind": "secret", "name": "X", "what": "x", "label": "two\nlines" }), "label"),
        (json!({ "kind": "spend", "vendor": "v", "item": "i", "amount": 1, "currency": "EUR", "how_often": "once", "card": "has space" }), "card"),
    ] {
        let refused = h.send("ask.raise", json!({ "title": "A test", "parts": [part] })).await.expect_err(why);
        assert!(format!("{refused:?}").contains(why), "{refused:?}");
    }
    let custom = json!({ "kind": "secret", "name": "BANK", "what": "The bank's sign-in", "secret_kind": "custom", "fields": [{ "key": "user", "label": "User", "input": "text" }, { "key": "pin", "label": "PIN" }] });
    h.send("ask.raise", json!({ "title": "A test", "parts": [custom] })).await.expect("raised");
    h.hub.stop().await;
}

#[test]
fn the_local_import_never_names_its_value_but_on_the_socket() {
    let caller = json!({ "kind": "member", "member": "mem_01JD0000000000000000000003" });
    let request = pill_hub::vault::import_request(&caller, "TRAVEL_CARD", "card", Some("Travel card"), Some("workspace"), false, CARD.as_bytes()).unwrap();
    let parsed: Value = serde_json::from_str(&request).unwrap();
    assert_eq!(parsed["name"], "secret.save");
    assert_eq!(parsed["args"]["owner"], "workspace");
    let refused = pill_hub::vault::import_request(&caller, "TRAVEL_CARD", "card", None, None, false, "".as_bytes()).unwrap_err();
    assert!(refused.contains("standard input"), "{refused}");
}

// ------------------------------------------------- Step 4 (Review 1 fixes)

/// The owner's assistant thread, made by an assistant line.
fn assistant_thread(h: &Hubbed) -> String {
    let mut member = h.client();
    member.harness("a-harness");
    member.done("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true }));
    let workspace = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    workspace["row"]["assistant_thread"].as_str().unwrap_or_else(|| panic!("no assistant thread: {workspace}")).to_owned()
}

fn spend(card: &str, amount: i64) -> Value {
    json!({ "id": "pay", "kind": "spend", "vendor": "An airline", "item": "A flight", "amount": amount, "currency": "EUR", "how_often": "once", "card": card })
}

/// P1-2: the owner's assistant approves a spend paid with a vaulted card
/// only while the card's policy lets his channels approve it, and a fill
/// on its yes holds only while it still does.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_assistant_approves_a_card_spend_only_when_its_channels_may() {
    let h = start_hub("vault-assistant-spend").await;
    let assistant = assistant_thread(&h);
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Trips" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Book a flight" }));
    h.save_card("TRAVEL_CARD").await;
    let mut worker = h.thread(&thread);
    let raise = |worker: &mut Client| {
        let raised = worker.cmd("ask.raise", json!({ "title": "Pay for the flight", "context": "Held for 20 minutes.", "parts": [spend("TRAVEL_CARD", 25000)] })).expect("raised");
        raised["output"]["ask"]["id"].as_str().unwrap().to_owned()
    };
    let yes = |ask: &str| json!({ "ask": ask, "part": "pay", "value": { "kind": "yes" } });
    let node = h.paired_away();
    let fill = |ask: &str| json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": node, "target": "T1", "ask": ask, "amount_minor": 25000, "currency": "EUR" });

    // By default (no policy) his assistant may not say yes to it.
    let ask = raise(&mut worker);
    let mut mine = h.thread(&assistant);
    let refused = mine.cmd("ask.answer", yes(&ask)).expect_err("the assistant may not approve it");
    assert!(refused.to_string().contains("policy"), "{refused}");
    // With the card letting his channels approve, it may: and the fill goes
    // on to the machine (away here).
    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD", "channels_may_approve": true })).await.expect("set");
    let ask = raise(&mut worker);
    mine.done("ask.answer", yes(&ask));
    let through = worker.cmd("secret.card_fill", fill(&ask)).expect_err("the machine is away");
    assert!(through.to_string().contains("that machine is away"), "{through}");
    // Taken back, the yes it gave no longer fills.
    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD" })).await.expect("cleared");
    let stale = worker.cmd("secret.card_fill", fill(&ask)).expect_err("refused");
    assert!(stale.to_string().contains("spend"), "{stale}");
    // The owner's own yes in the app always does.
    let ask = raise(&mut worker);
    h.send("ask.answer", json!({ "ask": ask, "part": "pay", "value": { "kind": "yes" }, "through": "the app" })).await.expect("approved");
    let own = worker.cmd("secret.card_fill", fill(&ask)).expect_err("the machine is away");
    assert!(own.to_string().contains("that machine is away"), "{own}");
    h.hub.stop().await;
}

/// P1-3: a member who is not the owner (a reviewer link's screen) never
/// fills a card or reads a TOTP code.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_member_who_is_not_the_owner_never_fills_a_card_or_reads_a_code() {
    let (h, bea) = start_hub_with_bea("vault-not-owner").await;
    h.save_card("TRAVEL_CARD").await;
    h.send("secret.save", json!({ "name": "OPS_TOTP", "kind": "totp", "value": SEED })).await.expect("kept");
    let bea = Actor::Member { member: bea };
    let fill = Command::SecretCardFill(serde_json::from_value(json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": NODE })).unwrap());
    let code = Command::SecretTotpCode(pill_proto::vault::SecretTotpCode { name: "OPS_TOTP".into(), ask: None });
    let link = Command::SecretIntakeLink(serde_json::from_value(json!({ "name": "BEAS_KEY" })).unwrap());
    for (n, command) in [fill, code, link].into_iter().enumerate() {
        let refused = h.hub.way.apply(Envelope::new(format!("bea-{n}"), bea.clone(), command)).await;
        assert!(matches!(refused, Err(Rejected::NotAllowed { .. })), "{refused:?}");
    }
    h.hub.stop().await;
}

/// P2-1: a capped blanket grant fills only for an amount and currency
/// given within its cap; P2-2: an approved spend fills within its amount,
/// at most ten times, and never once withdrawn.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_fill_keeps_to_its_grants_cap_and_its_spends_amount_and_uses() {
    let h = start_hub("vault-fill-caps").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Trips" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Book a flight" }));
    h.save_card("TRAVEL_CARD").await;
    let mut worker = h.thread(&thread);
    let node = h.paired_away();
    let fill = |extra: Value| {
        let mut args = json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": node, "target": "T1" });
        args.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        args
    };
    let passes = |answer: Result<Value, Value>| answer.expect_err("the machine is away").to_string().contains("that machine is away");

    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD", "projects": { project.as_str(): { "mode": "blanket", "max_amount_minor": 50000, "currency": "EUR" } } }))
        .await
        .expect("granted");
    for (extra, why) in [
        (json!({}), "no amount"),
        (json!({ "amount_minor": 60000, "currency": "EUR" }), "over the cap"),
        (json!({ "amount_minor": 40000, "currency": "USD" }), "another currency"),
        (json!({ "amount_minor": 0, "currency": "EUR" }), "nothing"),
    ] {
        let refused = worker.cmd("secret.card_fill", fill(extra)).expect_err(why).to_string();
        assert!(refused.contains("capped"), "{why}: {refused}");
    }
    assert!(passes(worker.cmd("secret.card_fill", fill(json!({ "amount_minor": 40000, "currency": "eur" })))), "within the cap");

    // Without a grant, an approved spend: within its amount, ten fills.
    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD" })).await.expect("cleared");
    let raised = worker.cmd("ask.raise", json!({ "title": "Pay", "context": "The flight to the conference is held for twenty minutes.", "parts": [spend("TRAVEL_CARD", 25000)] })).expect("raised");
    let ask = raised["output"]["ask"]["id"].as_str().unwrap().to_owned();
    h.send("ask.answer", json!({ "ask": ask, "part": "pay", "value": { "kind": "yes" }, "through": "the app" })).await.expect("approved");
    let over = worker.cmd("secret.card_fill", fill(json!({ "ask": ask, "amount_minor": 30000, "currency": "EUR" }))).expect_err("over").to_string();
    assert!(over.contains("approved"), "{over}");
    for n in 0..10 {
        assert!(passes(worker.cmd("secret.card_fill", fill(json!({ "ask": ask })))), "fill {n}");
    }
    let spent = worker.cmd("secret.card_fill", fill(json!({ "ask": ask }))).expect_err("used up").to_string();
    assert!(spent.contains("filled already"), "{spent}");

    // A yes to a spend whose ask was withdrawn fills nothing.
    let raised = worker
        .cmd("ask.raise", json!({ "title": "Pay", "context": "The hotel for the conference is held until tonight.", "parts": [spend("TRAVEL_CARD", 9000), { "id": "why", "kind": "text", "question": "Which room?" }] }))
        .expect("raised");
    let ask = raised["output"]["ask"]["id"].as_str().unwrap().to_owned();
    h.send("ask.answer", json!({ "ask": ask, "part": "pay", "value": { "kind": "yes" }, "through": "the app" })).await.expect("approved");
    worker.cmd("ask.withdraw", json!({ "ask": ask })).expect("withdrawn");
    let withdrawn = worker.cmd("secret.card_fill", fill(json!({ "ask": ask }))).expect_err("withdrawn").to_string();
    assert!(withdrawn.contains("spend"), "{withdrawn}");
    h.hub.stop().await;
}

/// M6: a policy grants only a kept card; a spend names only a kept card its
/// asker reaches. M7: a card kept from projects' lists is, to a project's
/// thread, as one not kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn names_are_checked_against_the_vault_and_a_hidden_card_is_as_none() {
    let h = start_hub("vault-names").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Trips" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Book a flight" }));
    h.save_card("TRAVEL_CARD").await;
    h.send("secret.save", json!({ "name": "AN_API_KEY", "kind": "api_key", "value": "sk-0123456789" })).await.expect("kept");
    for name in ["NO_SUCH_CARD", "AN_API_KEY"] {
        let refused = h.send("secret.set_policy", json!({ "secret": name, "channels_may_approve": true })).await;
        assert!(refused.is_err(), "{name}: {refused:?}");
    }
    let mut worker = h.thread(&thread);
    let refused = worker.cmd("ask.raise", json!({ "title": "Pay", "context": "A test spend that names a card the vault never kept.", "parts": [spend("NO_SUCH_CARD", 100)] })).expect_err("no such card");
    assert!(refused.to_string().contains("no card is kept"), "{refused}");

    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD", "allow_projects_list": false })).await.expect("hidden");
    let hidden = worker.cmd("secret.card_fill", json!({ "card": "TRAVEL_CARD", "field": "card_cvv" })).expect_err("hidden").to_string();
    let missing = worker.cmd("secret.card_fill", json!({ "card": "NO_SUCH_CARD", "field": "card_cvv" })).expect_err("missing").to_string();
    assert_eq!(hidden.replace("TRAVEL_CARD", "X"), missing.replace("NO_SUCH_CARD", "X"), "the same words either way");
    h.hub.stop().await;
}

/// M5: an `api_key` part takes a key saved before kinds were (`generic`).
/// M1: a link whose secret would be refused is not spent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn plain_kinds_are_one_and_a_refused_form_keeps_its_link() {
    let h = start_hub("vault-plain-saved").await;
    h.hub.keys.put_secret("OLD_KEY", "old-plain-0123456789", T0).unwrap();
    let raised = h
        .send("ask.raise", json!({ "title": "A key", "parts": [{ "id": "key", "kind": "secret", "name": "NEW_KEY", "what": "The API key", "secret_kind": "api_key" }] }))
        .await
        .expect("raised");
    let pill_proto::Output::Raised { ask } = raised.output else { unreachable!() };
    h.feed("pick-old", "ask.answer", json!({ "ask": ask.id, "part": "key", "value": { "kind": "given", "saved": "OLD_KEY" }, "through": "the app" })).await.expect("a plain key picks a plain key");

    // A form for a new secret under a name kept since: refused, and the
    // link stays good.
    let link = h.send("secret.intake_link", json!({ "name": "LATE_KEY", "secret_kind": "api_key" })).await.expect("a link");
    let pill_proto::Output::SecretIntakeLink { url, .. } = link.output else { unreachable!() };
    let token = token_of(&url);
    h.hub.keys.put_secret("LATE_KEY", "kept-meanwhile-0123456789", T0).unwrap();
    let refused = h.intake().answer(SecretIntake::Submit { token: token.clone(), hub_key: None, label: None, payload: json!("sk-new-0123456789"), deny: false, use_recovery_key: false }, None).await;
    assert!(!refused.ok && refused.error.as_deref().is_some_and(|e| e.contains("kept under")), "{refused:?}");
    let still = h.intake().answer(SecretIntake::GetSpec { token, hub_key: None }, None).await;
    assert!(still.ok, "the link was not spent: {still:?}");
    h.hub.stop().await;
}

// ------------------------------------------------ Step 4b (Review 2 fixes)

/// Review 2 P2-1: a capped grant never shadows an approved spend for a
/// larger purchase. P2-2: a card kept from projects' lists still fills on a
/// grant or an approved spend. A fill names its tab and a field this hub
/// knows.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_capped_or_hidden_card_still_fills_on_its_owners_yes_and_names_its_tab() {
    let h = start_hub("vault-capped-hidden").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Trips" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Book a flight" }));
    h.save_card("TRAVEL_CARD").await;
    let mut worker = h.thread(&thread);
    let node = h.paired_away();
    let machine = |answer: Result<Value, Value>| answer.expect_err("the machine is away").to_string().contains("that machine is away");

    // A capped grant, hidden from projects' lists.
    h.send(
        "secret.set_policy",
        json!({ "secret": "TRAVEL_CARD", "allow_projects_list": false, "projects": { project.as_str(): { "mode": "blanket", "max_amount_minor": 10000, "currency": "EUR" } } }),
    )
    .await
    .expect("granted");
    // Within the cap, hidden or not, it fills.
    assert!(machine(worker.cmd("secret.card_fill", json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": node, "target": "T1", "amount_minor": 9000, "currency": "EUR" }))));
    // Over the cap with the owner's yes to the larger spend, it fills too.
    let raised = worker
        .cmd("ask.raise", json!({ "title": "Pay", "context": "The flight to the conference is held for twenty minutes.", "parts": [spend("TRAVEL_CARD", 25000)] }))
        .expect("raised");
    let ask = raised["output"]["ask"]["id"].as_str().unwrap().to_owned();
    h.send("ask.answer", json!({ "ask": ask, "part": "pay", "value": { "kind": "yes" }, "through": "the app" })).await.expect("approved");
    let over = json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": node, "target": "T1", "ask": ask, "amount_minor": 25000, "currency": "EUR" });
    assert!(machine(worker.cmd("secret.card_fill", over.clone())), "the spend's yes counts beside a capped grant");
    // Without a target, refused by the hub before any machine is asked.
    let mut untargeted = over.clone();
    untargeted.as_object_mut().unwrap().remove("target");
    let refused = worker.cmd("secret.card_fill", untargeted).expect_err("no target").to_string();
    assert!(refused.contains("target"), "{refused}");
    // A field this hub does not know is refused before anything is read.
    let mut unknown = over;
    unknown["field"] = json!("card_pin");
    let refused = worker.cmd("secret.card_fill", unknown).expect_err("unknown field").to_string();
    assert!(refused.contains("`field` is one of"), "{refused}");
    h.hub.stop().await;
}

/// A card's fill as the machine it is sent to reads it: its value, its tab
/// and its id.
fn fill_of(frame: &pill_proto::wire::HubFrame) -> Option<(String, Option<String>, String)> {
    match frame {
        pill_proto::wire::HubFrame::VaultCardFill(order) => Some((order.value.clone(), order.target.clone(), order.id.clone())),
        _ => None,
    }
}

/// A card's value goes to a machine of the owner's alone, never into a
/// cloud sandbox (VC-4, Review #41679 P2). A node whose hello names the
/// sandbox provider it runs in is refused even when it says it fills, on a
/// card granted to the thread's project, and is sent nothing; the owner's
/// machine saying the same, on the same grant, is sent the fill, answers
/// it, and the thread hears it was filled, never the value.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_card_is_never_filled_in_a_cloud_sandbox_and_is_on_the_owners_machine() {
    const MACHINE: &str = "nod_01JD0000000000000000000011";
    const SANDBOX: &str = "nod_01JD0000000000000000000012";
    let h = start_hub("vault-no-sandbox").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Trips" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Book a flight" }));
    h.save_card("TRAVEL_CARD").await;
    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD", "projects": { project.as_str(): { "mode": "blanket" } } })).await.expect("granted");
    for (id, name) in [(MACHINE, "MacBook Pro"), (SANDBOX, "A sandbox")] {
        member.done("node.pair", json!({ "id": id, "name": name, "public_key": pill_hub::keys::digest(&format!("key-of-{id}")) }));
    }
    let address = format!("ws://{}", h.hub.node_address());
    let fills = ["durable_steer", pill_proto::vault::VAULT_CARD_FILL_FEATURE];
    let mut sandbox = StandIn::welcomed_in_sandbox(&address, SANDBOX, &format!("key-of-{SANDBOX}"), &fills, "sbx_01JD0000000000000000000001").await;
    let mut machine = match StandIn::hello_full(&address, MACHINE, &format!("key-of-{MACHINE}"), None, false, &fills).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    for id in [SANDBOX, MACHINE] {
        said_connected(&h.hub, &pill_proto::NodeId::parse(id).unwrap()).await;
    }
    assert!(h.hub.nodes.in_sandbox(&pill_proto::NodeId::parse(SANDBOX).unwrap()) && h.hub.nodes.says(&pill_proto::NodeId::parse(SANDBOX).unwrap(), pill_proto::vault::VAULT_CARD_FILL_FEATURE), "a sandbox that says it fills");
    let fill = |node: &str| json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": node, "target": "T1", "selector": "#cc" });

    // Named, the sandbox is refused at once, and sent nothing.
    let mut agent = h.thread(&thread);
    let refused = agent.cmd("secret.card_fill", fill(SANDBOX)).expect_err("never in a sandbox").to_string();
    assert!(refused.contains(pill_hub::vault::NOT_A_MACHINE) && !refused.contains(PAN), "{refused}");
    let sent = tokio::time::timeout(std::time::Duration::from_millis(500), sandbox.until("no fill", fill_of)).await;
    assert!(sent.is_err(), "a sandbox is sent no fill");

    // The owner's machine is sent it, and its answer is the thread's.
    let asked = tokio::task::spawn_blocking(move || agent.cmd("secret.card_fill", fill(MACHINE)));
    let (value, target, id) = machine.until("the fill", fill_of).await;
    assert_eq!((value.as_str(), target.as_deref()), (PAN, Some("T1")));
    machine.send(&pill_proto::wire::NodeFrame::VaultCardFilled(pill_proto::wire::VaultCardFilled { id, ok: true, error: None })).await;
    let filled = asked.await.unwrap().expect("filled").to_string();
    assert!(filled.contains("4242") && !filled.contains(PAN), "{filled}");
    let sent = tokio::time::timeout(std::time::Duration::from_millis(300), sandbox.until("no fill", fill_of)).await;
    assert!(sent.is_err(), "the sandbox is still sent nothing");
    sandbox.close().await;
    machine.close().await;
    h.hub.stop().await;
}

/// An Agent-Managed server (attached by a thread through its cloud
/// integration, and run by an agent) is no machine of the owner's: one that
/// says it fills, on a card granted to that very thread's project, is
/// refused before what it says is asked, and is sent nothing (VC-4, Review
/// #42065 P2).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_card_is_never_filled_on_an_agent_managed_server() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    const CLOUD: &str = "hetzner-cloud";
    let h = start_hub("vault-agent-managed").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Shop" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Run the shop" }));
    h.save_card("TRAVEL_CARD").await;
    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD", "projects": { project.as_str(): { "mode": "blanket" } } })).await.expect("granted");

    // The thread attaches a server; on the owner's yes it joins.
    member.done("integration.connect", json!({ "integration_id": CLOUD }));
    member.created("integration.profile_add", json!({ "integration_id": CLOUD, "name": "Work" }));
    let mut agent = h.thread(&thread);
    let sent = agent.cmd("agent_node.attach", json!({ "integration_id": CLOUD, "profile": "work", "label": "Shop box", "transport": "outbound_join", "host_display": "shop-1.lan", "purpose": "Serve the shop" })).expect("asked");
    let ask = sent["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask was raised: {sent}")).to_owned();
    let part = sent["output"]["ask"]["parts"][0]["id"].as_str().unwrap().to_owned();
    let answered = member.done("ask.answer", json!({ "ask": ask, "part": part, "value": { "kind": "yes" } }));
    let token = answered["output"]["token"].as_str().unwrap_or_else(|| panic!("no token: {answered}")).to_owned();
    let address = format!("ws://{}", h.hub.node_address());
    let server = pill_proto::NodeId::parse("nod_01JD0000000000000000000021").unwrap();
    let key = format!("{}0123456789abcdef", "k".repeat(24));
    {
        let (mut socket, _) = tokio_tungstenite::connect_async(&address).await.expect("the hub's port");
        let hello = json!({ "frame": "hello", "wire": pill_proto::wire::WIRE_VERSION, "node": server, "key": key, "engine": "stand-in", "version": "0", "join": token, "machine": "shop-1", "os": "Ubuntu 24.04" });
        socket.send(Message::Text(hello.to_string())).await.unwrap();
        loop {
            match tokio::time::timeout(std::time::Duration::from_secs(15), socket.next()).await.expect("an answer to the join") {
                Some(Ok(Message::Text(text))) => {
                    assert!(matches!(serde_json::from_str::<pill_proto::wire::HubFrame>(&text), Ok(pill_proto::wire::HubFrame::Welcome(_))), "not joined: {text}");
                    break;
                }
                Some(Ok(_)) => continue,
                other => panic!("not joined: {other:?}"),
            }
        }
    }
    let row = member.get("row", json!({ "kind": "node", "id": server }))["row"].clone();
    assert_eq!(row["agent_managed"]["owner_project"], project.as_str(), "an Agent-Managed server of the thread's project: {row}");

    // Back as itself, saying it fills.
    let fills = ["durable_steer", pill_proto::vault::VAULT_CARD_FILL_FEATURE];
    let mut node = match StandIn::hello_full(&address, server.as_str(), &key, None, false, &fills).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    said_connected_when(&h.hub, &server, pill_proto::vault::VAULT_CARD_FILL_FEATURE, |nodes| nodes.says(&server, pill_proto::vault::VAULT_CARD_FILL_FEATURE)).await;
    assert!(!h.hub.nodes.in_sandbox(&server) && !h.hub.nodes.is_sandbox_link(&server), "no sandbox: the record's word alone tells it");

    let refused = agent.cmd("secret.card_fill", json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": server, "target": "T1", "selector": "#cc" })).expect_err("never on an Agent-Managed server").to_string();
    assert!(refused.contains(pill_hub::vault::NOT_A_MACHINE) && !refused.contains(PAN), "{refused}");
    let sent = tokio::time::timeout(std::time::Duration::from_millis(500), node.until("no fill", fill_of)).await;
    assert!(sent.is_err(), "an Agent-Managed server is sent no fill");
    node.close().await;
    h.hub.stop().await;
}

/// A node the record keeps as a provider's sandbox (its first hello named a
/// provider the workspace has) is refused on the record's word alone: back
/// with a hello that leaves its provider out and says it fills, it is not
/// one now by what it says, and is still refused and sent nothing (VC-4,
/// Review #42065).
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_the_record_keeps_as_a_sandbox_is_refused_whatever_its_hello_says_now() {
    const BOX: &str = "nod_01JD0000000000000000000022";
    let h = start_hub("vault-sandbox-row").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Trips" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Book a flight" }));
    h.save_card("TRAVEL_CARD").await;
    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD", "projects": { project.as_str(): { "mode": "blanket" } } })).await.expect("granted");
    // A provider that runs nothing (`describe` alone): enough for a node's
    // hello to name one the workspace has.
    let program = h._scratch.dir.join("pill-sandbox-lab");
    std::fs::write(&program, "#!/bin/sh\necho '{\"api\":1,\"name\":\"Lab\",\"fields\":{}}'\n").unwrap();
    std::fs::set_permissions(&program, <std::fs::Permissions as std::os::unix::fs::PermissionsExt>::from_mode(0o755)).unwrap();
    member.done("sandbox_provider.add", json!({ "kind": "custom", "plugin": program.display().to_string(), "name": "Lab" }));
    let provider = h.hub.record.read(|store| Ok(store.find::<pill_proto::Workspace>(pill_proto::WORKSPACE_KEY)?.expect("the workspace").sandbox_providers)).await.unwrap().into_iter().find(|p| p.name == "Lab").expect("the provider").id;
    member.done("node.pair", json!({ "id": BOX, "name": "A box", "public_key": pill_hub::keys::digest(&format!("key-of-{BOX}")) }));
    let id = pill_proto::NodeId::parse(BOX).unwrap();
    let address = format!("ws://{}", h.hub.node_address());
    let fills = ["durable_steer", pill_proto::vault::VAULT_CARD_FILL_FEATURE];

    // First as the provider's sandbox: the record keeps it as one.
    let first = StandIn::welcomed_in_sandbox(&address, BOX, &format!("key-of-{BOX}"), &fills, provider.as_str()).await;
    let began = std::time::Instant::now();
    loop {
        let row = h.hub.record.read(move |store| store.find::<pill_proto::Node>(BOX)).await.unwrap();
        if row.is_some_and(|row| row.sandbox.is_some()) {
            break;
        }
        assert!(began.elapsed() < std::time::Duration::from_secs(10), "the record never kept it as a sandbox");
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    first.close().await;

    // Back with no provider named, saying it fills.
    let mut node = match StandIn::hello_full(&address, BOX, &format!("key-of-{BOX}"), None, false, &fills).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    said_connected_when(&h.hub, &id, "no sandbox, and vault_card_fill", |nodes| !nodes.in_sandbox(&id) && nodes.says(&id, pill_proto::vault::VAULT_CARD_FILL_FEATURE)).await;
    assert!(!h.hub.nodes.is_sandbox_link(&id));

    let mut agent = h.thread(&thread);
    let refused = agent.cmd("secret.card_fill", json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": BOX, "target": "T1", "selector": "#cc" })).expect_err("never in a sandbox").to_string();
    assert!(refused.contains(pill_hub::vault::NOT_A_MACHINE) && !refused.contains(PAN), "{refused}");
    let sent = tokio::time::timeout(std::time::Duration::from_millis(500), node.until("no fill", fill_of)).await;
    assert!(sent.is_err(), "a sandbox the record keeps is sent no fill");
    node.close().await;
    h.hub.stop().await;
}

// ------------------------------------- one ask, several spends of a card

const NODE: &str = "nod_01ARZ3NDEKTSV4RRFFQ69G5FAV";

fn bill(id: &str, card: &str, amount: i64, currency: &str) -> Value {
    json!({ "id": id, "kind": "spend", "vendor": format!("The {id} company"), "item": "This month's bill", "amount": amount, "currency": currency, "how_often": "once", "card": card })
}

/// Fills `TRAVEL_CARD`'s number on `ask`, with what else is given.
fn try_fill(worker: &mut Client, ask: &str, extra: Value) -> Result<Value, Value> {
    let mut args = json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": NODE, "target": "T1", "ask": ask });
    args.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    worker.cmd("secret.card_fill", args)
}

/// The fill was allowed and counted: it went on to the machine, away here.
#[track_caller]
fn allowed(worker: &mut Client, ask: &str, extra: Value) {
    let said = try_fill(worker, ask, extra.clone()).expect_err("the machine is away").to_string();
    assert!(said.contains("that machine is away"), "{extra}: {said}");
}

/// The fill was refused before any machine was asked: the words of it.
#[track_caller]
fn refused(worker: &mut Client, ask: &str, extra: Value) -> String {
    let said = try_fill(worker, ask, extra.clone()).expect_err("refused").to_string();
    assert!(!said.contains("that machine is away"), "{extra}: {said}");
    said
}

#[track_caller]
fn raise_bills(worker: &mut Client, parts: Vec<Value>) -> String {
    raise_parts(worker, parts, false)
}

/// An ask of these parts, which go `together` or each on its own.
#[track_caller]
fn raise_parts(worker: &mut Client, parts: Vec<Value>, together: bool) -> String {
    let raised = worker.cmd("ask.raise", json!({ "title": "Pay this month's bills", "context": "The household bills are due tonight, each paid on its own page.", "parts": parts, "together": together })).expect("raised");
    raised["output"]["ask"]["id"].as_str().unwrap().to_owned()
}

async fn answer(h: &Hubbed, ask: &str, part: &str, kind: &str) {
    h.send("ask.answer", json!({ "ask": ask, "part": part, "value": { "kind": kind }, "through": "the app" })).await.expect("answered");
}

/// A project's thread, with `TRAVEL_CARD` kept and `NODE` paired.
async fn worker_of(h: &Hubbed) -> Client {
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Home" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Pay the bills" }));
    h.save_card("TRAVEL_CARD").await;
    h.paired_away();
    h.thread(&thread)
}

/// Three bills approved and a fourth left unanswered, in one ask.
async fn bills(h: &Hubbed, worker: &mut Client) -> String {
    let ask = raise_bills(
        worker,
        vec![bill("eand_mobile", "TRAVEL_CARD", 52519, "AED"), bill("eand_neo", "TRAVEL_CARD", 54495, "AED"), bill("logic_utilities", "TRAVEL_CARD", 57107, "AED"), bill("dewa", "TRAVEL_CARD", 90000, "AED")],
    );
    for part in ["eand_mobile", "eand_neo", "logic_utilities"] {
        answer(h, &ask, part, "yes").await;
    }
    ask
}

/// Each approved spend of an ask fills on its own terms: by its `part`, or
/// by the only one the amount and currency fit. Never a guess between two.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_spend_of_an_ask_fills_on_its_own_terms() {
    let h = start_hub("vault-multi-spend").await;
    let mut worker = worker_of(&h).await;
    let ask = bills(&h, &mut worker).await;

    for (part, amount) in [("eand_mobile", 52519), ("eand_neo", 54495), ("logic_utilities", 57107)] {
        allowed(&mut worker, &ask, json!({ "part": part, "amount_minor": amount, "currency": "AED" }));
        allowed(&mut worker, &ask, json!({ "part": format!(" {part} "), "amount_minor": amount, "currency": "aed" }));
        // The form's next fields, with the part alone.
        allowed(&mut worker, &ask, json!({ "part": part }));
        // Held to that part's terms, though a larger one was approved too.
        for bad in [
            json!({ "part": part, "amount_minor": amount + 1, "currency": "AED" }),
            json!({ "part": part, "amount_minor": amount, "currency": "USD" }),
            json!({ "part": part, "amount_minor": amount }),
            json!({ "part": part, "amount_minor": 0, "currency": "AED" }),
            json!({ "part": part, "currency": "USD" }),
        ] {
            let said = refused(&mut worker, &ask, bad);
            assert!(said.contains(&format!("the spend approved {amount} AED")), "{said}");
        }
    }

    // A part unanswered, or none of the ask's: as no approved spend.
    for part in ["dewa", "no_such_part", "EAND_MOBILE"] {
        let said = refused(&mut worker, &ask, json!({ "part": part, "amount_minor": 100, "currency": "AED" }));
        assert!(said.contains("an approved `spend` naming it"), "{part}: {said}");
    }
    for part in ["", "  "] {
        let said = refused(&mut worker, &ask, json!({ "part": part, "amount_minor": 57107, "currency": "AED" }));
        assert!(said.contains("`part` must name a part id of `ask`"), "{part:?}: {said}");
    }

    // No part named: only the one part an amount fits.
    allowed(&mut worker, &ask, json!({ "amount_minor": 57107, "currency": "AED" }));
    // Two or three it fits: refused, naming those alone.
    let said = refused(&mut worker, &ask, json!({ "amount_minor": 52519, "currency": "AED" }));
    assert!(said.contains("pass `part`") && ["eand_mobile", "eand_neo", "logic_utilities"].iter().all(|part| said.contains(part)) && !said.contains("dewa"), "{said}");
    let said = refused(&mut worker, &ask, json!({ "amount_minor": 54000, "currency": "AED" }));
    assert!(said.contains("pass `part`") && said.contains("eand_neo") && said.contains("logic_utilities") && !said.contains("eand_mobile"), "{said}");
    // None it fits: refused, saying what was approved.
    for bad in [json!({ "amount_minor": 57108, "currency": "AED" }), json!({ "amount_minor": 57107, "currency": "USD" }), json!({ "amount_minor": 57107 }), json!({ "amount_minor": -1, "currency": "AED" }), json!({ "currency": "USD" })] {
        let said = refused(&mut worker, &ask, bad);
        assert!(said.contains("no approved spend part") && said.contains("`eand_mobile` (52519 AED)") && said.contains("`logic_utilities` (57107 AED)") && !said.contains("dewa"), "{said}");
    }
    // Nothing to tell them apart by: refused, naming every approved one.
    for vague in [json!({}), json!({ "currency": "AED" })] {
        let said = refused(&mut worker, &ask, vague);
        assert!(said.contains("pass `part`") && ["eand_mobile", "eand_neo", "logic_utilities"].iter().all(|part| said.contains(part)) && !said.contains("dewa"), "{said}");
    }
    h.hub.stop().await;
}

/// Each approved spend has its own ten fills: one used up takes none of
/// another's, and is never passed over for one that has some left.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_spend_of_an_ask_has_its_own_fills() {
    let h = start_hub("vault-multi-fills").await;
    let mut worker = worker_of(&h).await;
    let ask = bills(&h, &mut worker).await;
    // A refused fill is not counted.
    refused(&mut worker, &ask, json!({ "part": "logic_utilities", "amount_minor": 57108, "currency": "AED" }));
    refused(&mut worker, &ask, json!({ "amount_minor": 54000, "currency": "AED" }));
    // Counted alike with the part named or singled out by its amount.
    let bill = json!({ "amount_minor": 57107, "currency": "AED" });
    for n in 0..10 {
        allowed(&mut worker, &ask, if n % 2 == 0 { json!({ "part": "logic_utilities" }) } else { bill.clone() });
    }
    assert!(refused(&mut worker, &ask, json!({ "part": "logic_utilities" })).contains("filled already"));
    // Spent, it is still the one its amount singles out, and still one of
    // the two a smaller amount fits: neither goes to a part with fills left.
    assert!(refused(&mut worker, &ask, bill).contains("filled already"));
    assert!(refused(&mut worker, &ask, json!({ "amount_minor": 54000, "currency": "AED" })).contains("pass `part`"));

    // The others have all ten of theirs.
    for part in ["eand_mobile", "eand_neo"] {
        for _ in 0..10 {
            allowed(&mut worker, &ask, json!({ "part": part }));
        }
        assert!(refused(&mut worker, &ask, json!({ "part": part })).contains("filled already"), "{part}");
    }
    h.hub.stop().await;
}

/// Each approved spend's five minutes run from its own first fill.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_spend_of_an_ask_has_its_own_checkout_window() {
    const MINUTE: i64 = 60 * 1000;
    let h = start_hub("vault-multi-window").await;
    let mut worker = worker_of(&h).await;
    let ask = bills(&h, &mut worker).await;
    allowed(&mut worker, &ask, json!({ "part": "eand_mobile" }));
    h.clock.advance(4 * MINUTE);
    allowed(&mut worker, &ask, json!({ "part": "eand_mobile" }));
    allowed(&mut worker, &ask, json!({ "part": "eand_neo" }));
    h.clock.advance(2 * MINUTE);
    assert!(refused(&mut worker, &ask, json!({ "part": "eand_mobile" })).contains("filled already"));
    allowed(&mut worker, &ask, json!({ "part": "eand_neo" }));
    h.clock.advance(4 * MINUTE);
    assert!(refused(&mut worker, &ask, json!({ "part": "eand_neo" })).contains("filled already"));
    allowed(&mut worker, &ask, json!({ "part": "logic_utilities" }));
    // Its yes lapses all the same, thirty minutes on.
    h.clock.advance(21 * MINUTE);
    assert!(refused(&mut worker, &ask, json!({ "part": "logic_utilities" })).contains("an approved `spend` naming it"));
    h.hub.stop().await;
}

/// Only this card's approved spends are chosen between: a no, a part left
/// unanswered and another card's are none of them. Two currencies tell two
/// parts apart.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_cards_own_approved_spends_are_chosen_between() {
    let h = start_hub("vault-multi-partial").await;
    let mut worker = worker_of(&h).await;
    h.save_card("OTHER_CARD").await;
    let ask = raise_bills(
        &mut worker,
        vec![bill("said_no", "TRAVEL_CARD", 90000, "EUR"), bill("others", "OTHER_CARD", 80000, "EUR"), bill("mine", "TRAVEL_CARD", 25000, "EUR"), bill("waiting", "TRAVEL_CARD", 70000, "EUR")],
    );
    answer(&h, &ask, "said_no", "no").await;
    answer(&h, &ask, "others", "yes").await;
    answer(&h, &ask, "mine", "yes").await;
    allowed(&mut worker, &ask, json!({}));
    allowed(&mut worker, &ask, json!({ "currency": "eur" }));
    allowed(&mut worker, &ask, json!({ "amount_minor": 25000, "currency": "EUR" }));
    for bad in [json!({ "amount_minor": 25001, "currency": "EUR" }), json!({ "currency": "USD" })] {
        let said = refused(&mut worker, &ask, bad);
        assert!(said.contains("the spend approved 25000 EUR: a fill names that currency and at most that amount"), "{said}");
    }
    for part in ["said_no", "others", "waiting"] {
        let said = refused(&mut worker, &ask, json!({ "part": part, "amount_minor": 100, "currency": "EUR" }));
        assert!(said.contains("an approved `spend` naming it"), "{part}: {said}");
    }

    let ask = raise_bills(&mut worker, vec![bill("euros", "TRAVEL_CARD", 25000, "EUR"), bill("dollars", "TRAVEL_CARD", 90000, "USD")]);
    answer(&h, &ask, "euros", "yes").await;
    answer(&h, &ask, "dollars", "yes").await;
    allowed(&mut worker, &ask, json!({ "amount_minor": 25000, "currency": "EUR" }));
    allowed(&mut worker, &ask, json!({ "amount_minor": 25000, "currency": "USD" }));
    allowed(&mut worker, &ask, json!({ "currency": "EUR" }));
    let said = refused(&mut worker, &ask, json!({ "amount_minor": 90000, "currency": "EUR" }));
    assert!(said.contains("no approved spend part"), "a dollar part's amount in euros: {said}");
    let said = refused(&mut worker, &ask, json!({ "part": "dollars", "currency": "EUR" }));
    assert!(said.contains("the spend approved 90000 USD"), "{said}");
    h.hub.stop().await;
}

/// A yes of a member who is not the owner approves no part, named or not,
/// and leaves the owner's own the only one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_owners_yes_approves_a_part() {
    let (h, bea) = start_hub_with_bea("vault-multi-not-owner").await;
    let mut worker = worker_of(&h).await;
    let ask = raise_bills(&mut worker, vec![bill("beas", "TRAVEL_CARD", 90000, "EUR"), bill("owners", "TRAVEL_CARD", 25000, "EUR")]);
    let yes: Command = serde_json::from_value(json!({ "name": "ask.answer", "args": { "ask": ask, "part": "beas", "value": { "kind": "yes" }, "through": "the app" } })).unwrap();
    h.hub.way.apply(Envelope::new("bea-yes", Actor::Member { member: bea }, yes)).await.expect("the record takes a member's yes");
    for extra in [json!({}), json!({ "part": "beas" }), json!({ "amount_minor": 90000, "currency": "EUR" })] {
        let said = refused(&mut worker, &ask, extra);
        assert!(said.contains("an approved `spend` naming it"), "{said}");
    }
    answer(&h, &ask, "owners", "yes").await;
    allowed(&mut worker, &ask, json!({}));
    refused(&mut worker, &ask, json!({ "part": "beas" }));
    let said = refused(&mut worker, &ask, json!({ "amount_minor": 90000, "currency": "EUR" }));
    assert!(said.contains("the spend approved 25000 EUR"), "{said}");
    h.hub.stop().await;
}

/// A card kept from projects' lists tells nothing of an ask's parts: every
/// refusal of a fill is the very words of a card not kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_hidden_cards_part_refusals_say_nothing_of_it() {
    let h = start_hub("vault-multi-hidden").await;
    let mut worker = worker_of(&h).await;
    let ask = bills(&h, &mut worker).await;
    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD", "allow_projects_list": false })).await.expect("hidden");
    for extra in [
        json!({}),
        json!({ "amount_minor": 52519, "currency": "AED" }),
        json!({ "amount_minor": 99999, "currency": "AED" }),
        json!({ "currency": "USD" }),
        json!({ "part": "dewa" }),
        json!({ "part": "no_such_part" }),
        json!({ "part": " " }),
        json!({ "part": "eand_mobile", "amount_minor": 52520, "currency": "AED" }),
    ] {
        let hidden = refused(&mut worker, &ask, extra.clone());
        let mut missing = json!({ "card": "NO_SUCH_CARD" });
        missing.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        let missing = refused(&mut worker, &ask, missing);
        assert_eq!(hidden.replace("TRAVEL_CARD", "X"), missing.replace("NO_SUCH_CARD", "X"), "{extra}");
    }
    // The owner's yes still fills it, and a part used up is as hidden.
    for _ in 0..10 {
        allowed(&mut worker, &ask, json!({ "part": "eand_mobile" }));
    }
    let spent = refused(&mut worker, &ask, json!({ "part": "eand_mobile" }));
    let missing = refused(&mut worker, &ask, json!({ "card": "NO_SUCH_CARD", "part": "eand_mobile" }));
    assert_eq!(spent.replace("TRAVEL_CARD", "X"), missing.replace("NO_SUCH_CARD", "X"));
    h.hub.stop().await;
}

/// Of an ask whose parts go together, no approved spend fills until every
/// required part is answered, named or not; then each fills on its own yes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn spends_that_go_together_wait_for_every_required_answer() {
    let h = start_hub("vault-multi-together").await;
    let mut worker = worker_of(&h).await;
    let trip = || {
        let mut extra = bill("lounge", "TRAVEL_CARD", 4000, "EUR");
        extra["required"] = json!(false);
        vec![bill("flight", "TRAVEL_CARD", 30000, "EUR"), bill("hotel", "TRAVEL_CARD", 20000, "EUR"), extra]
    };
    let fills = [json!({}), json!({ "part": "flight" }), json!({ "part": "flight", "amount_minor": 30000, "currency": "EUR" }), json!({ "amount_minor": 30000, "currency": "EUR" })];

    let ask = raise_parts(&mut worker, trip(), true);
    answer(&h, &ask, "flight", "yes").await;
    for extra in &fills {
        let said = refused(&mut worker, &ask, extra.clone());
        assert!(said.contains("an approved `spend` naming it"), "{extra}: {said}");
    }
    // Both required ones answered: the optional one holds nothing back.
    answer(&h, &ask, "hotel", "yes").await;
    allowed(&mut worker, &ask, json!({ "part": "flight", "amount_minor": 30000, "currency": "EUR" }));
    allowed(&mut worker, &ask, json!({ "part": "hotel", "amount_minor": 20000, "currency": "EUR" }));
    allowed(&mut worker, &ask, json!({ "amount_minor": 30000, "currency": "EUR" }));
    refused(&mut worker, &ask, json!({ "part": "lounge" }));

    // A no is an answer too, and approves nothing of its own.
    let ask = raise_parts(&mut worker, trip(), true);
    answer(&h, &ask, "flight", "yes").await;
    refused(&mut worker, &ask, json!({ "part": "flight" }));
    answer(&h, &ask, "hotel", "no").await;
    allowed(&mut worker, &ask, json!({ "part": "flight" }));
    refused(&mut worker, &ask, json!({ "part": "hotel" }));

    // Parts that do not go together fill as each is approved.
    let ask = raise_parts(&mut worker, trip(), false);
    answer(&h, &ask, "flight", "yes").await;
    for extra in fills {
        allowed(&mut worker, &ask, extra);
    }

    // A hidden card's wait reads as a card not kept.
    h.send("secret.set_policy", json!({ "secret": "TRAVEL_CARD", "allow_projects_list": false })).await.expect("hidden");
    let ask = raise_parts(&mut worker, trip(), true);
    answer(&h, &ask, "flight", "yes").await;
    for extra in [json!({}), json!({ "part": "flight" })] {
        let hidden = refused(&mut worker, &ask, extra.clone());
        let mut missing = json!({ "card": "NO_SUCH_CARD" });
        missing.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        let missing = refused(&mut worker, &ask, missing);
        assert_eq!(hidden.replace("TRAVEL_CARD", "X"), missing.replace("NO_SUCH_CARD", "X"), "{extra}");
    }
    answer(&h, &ask, "hotel", "yes").await;
    allowed(&mut worker, &ask, json!({ "part": "flight" }));
    h.hub.stop().await;
}

/// A part id raised with spaces around it is named with or without them,
/// and never stands in for one that differs from it by spaces alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_padded_part_id_names_its_own_part_alone() {
    let h = start_hub("vault-multi-padded").await;
    let mut worker = worker_of(&h).await;
    let ask = raise_bills(
        &mut worker,
        vec![bill(" lone ", "TRAVEL_CARD", 10000, "EUR"), bill("twin", "TRAVEL_CARD", 20000, "EUR"), bill(" twin", "TRAVEL_CARD", 30000, "EUR"), bill(" pair", "TRAVEL_CARD", 40000, "EUR"), bill("pair ", "TRAVEL_CARD", 40000, "EUR")],
    );
    for part in [" lone ", " twin", " pair", "pair "] {
        answer(&h, &ask, part, "yes").await;
    }
    for part in ["lone", " lone ", "lone "] {
        allowed(&mut worker, &ask, json!({ "part": part, "amount_minor": 10000, "currency": "EUR" }));
        assert!(refused(&mut worker, &ask, json!({ "part": part, "amount_minor": 10001, "currency": "EUR" })).contains("the spend approved 10000 EUR"), "{part:?}");
    }
    // The unanswered twin's own id never borrows the other's yes.
    assert!(refused(&mut worker, &ask, json!({ "part": "twin" })).contains("an approved `spend` naming it"));
    allowed(&mut worker, &ask, json!({ "part": " twin", "amount_minor": 30000, "currency": "EUR" }));
    // Both approved, each is held to its own terms.
    answer(&h, &ask, "twin", "yes").await;
    assert!(refused(&mut worker, &ask, json!({ "part": "twin", "amount_minor": 30000, "currency": "EUR" })).contains("the spend approved 20000 EUR"));
    assert!(refused(&mut worker, &ask, json!({ "part": " twin", "amount_minor": 30001, "currency": "EUR" })).contains("the spend approved 30000 EUR"));
    // An id that is neither of two padded ones is not guessed between them.
    let said = refused(&mut worker, &ask, json!({ "part": "pair", "amount_minor": 40000, "currency": "EUR" }));
    assert!(said.contains("pass `part`") && said.contains("` pair`") && said.contains("`pair `") && !said.contains("twin"), "{said}");
    allowed(&mut worker, &ask, json!({ "part": " pair" }));
    h.hub.stop().await;
}
