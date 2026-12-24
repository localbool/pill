//! Password manager sync on a hub (VS-1): who may fill a vaulted login
//! (the owner, a blanket grant, an item's own policy over its source's
//! default, an approved ask naming it from the same thread within its
//! window, once every required part is answered when its parts go
//! together), where (its own https sites, narrowed by its policy; never a
//! cloud sandbox or a node the record does not keep), and a machine pool
//! passing over a machine that went away for the next.

mod common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::vault::{ExternalItem, VaultProvider, VAULT_LOGIN_FILL_FEATURE, VAULT_SYNC_FEATURE};
use pill_vault_sync::memory::MemoryAdapter;
use pill_proto::wire::{HubFrame, NodeFrame, VaultSyncBatch};
use pill_proto::{Actor, Applied, MemberId, Rejected, ThreadId};
use serde_json::{json, Value};

const MASTER: &str = "0303030303030303030303030303030303030303030303030303030303030303";
const T0: i64 = 1_900_000_000_000;
/// A node the record keeps no row of.
const UNKNOWN_NODE: &str = "nod_01ARZ3NDEKTSV4RRFFQ69G5FAV";

struct Hubbed {
    hub: Hub,
    owner: MemberId,
    clock: Arc<ManualClock>,
    _scratch: Scratch,
}

async fn start_hub(name: &str) -> Hubbed {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.master_key = Some(pill_hub::keys::Kek::from_hex(MASTER).unwrap());
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    Hubbed { hub, owner, clock, _scratch: scratch }
}

/// A hub with a second member, Bea, who is not its owner.
async fn start_hub_with_bea(name: &str) -> (Hubbed, MemberId) {
    use pill_proto::{IdGen, Member, MemberRole, Revision};
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.master_key = Some(pill_hub::keys::Kek::from_hex(MASTER).unwrap());
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let bea: MemberId = IdGen::new().id(2);
    {
        let row = Member { id: bea.clone(), name: "Bea".into(), role: MemberRole::Member, revoked: false, whats_new_seen: None, ui_prefs: None, notification_prefs: None, in_app_read_at: None, rev: Revision(1), created_rev: Revision(1) };
        let db = rusqlite::Connection::open(config.record_path()).unwrap();
        db.execute("INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) VALUES (?1, 1, 1, 0, ?2, 0)", rusqlite::params![bea.as_str(), serde_json::to_string(&row).unwrap()]).unwrap();
    }
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    (Hubbed { hub, owner, clock, _scratch: scratch }, bea)
}

impl Hubbed {
    async fn send(&self, name: &str, args: Value) -> Result<Applied, Rejected> {
        self.hub.way.send(Actor::Member { member: self.owner.clone() }, None, name, args, vec![]).await
    }

    fn client(&self) -> Client {
        Client::connect(&self.hub.config.socket, json!({ "kind": "member", "member": self.owner.to_string(), "key": self.hub.keys.local_key() }))
    }

    fn thread(&self, thread: &str) -> Client {
        connect_thread(&self.hub, &ThreadId::parse(thread).unwrap(), T0)
    }
}

fn assistant_thread(h: &Hubbed) -> String {
    let mut member = h.client();
    member.harness("a-harness");
    member.done("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true }));
    let workspace = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    workspace["row"]["assistant_thread"].as_str().unwrap_or_else(|| panic!("no assistant thread: {workspace}")).to_owned()
}

/// Why it was refused, as the hub said it (an error's `rejected.reason`,
/// never the tool's schema told beside it).
fn reason(said: &str) -> String {
    serde_json::from_str::<Value>(said).ok().and_then(|value| value["rejected"]["reason"].as_str().map(str::to_owned)).unwrap_or_else(|| said.to_owned())
}

/// The hub's in-memory managers for every test here, set once (they share
/// one process), one manager per test: Keeper (a source's blanket),
/// Bitwarden (a tombstoned login), 1Password (a change keeping what is
/// never shown), Proton Pass (an item narrowed from its source's blanket)
/// and Dashlane (what is told of one gone upstream).
struct Managers {
    keeper: MemoryAdapter,
    bitwarden: MemoryAdapter,
    onepassword: MemoryAdapter,
    proton: MemoryAdapter,
    dashlane: MemoryAdapter,
}

fn adapters() -> &'static Managers {
    static ADAPTERS: std::sync::OnceLock<Managers> = std::sync::OnceLock::new();
    ADAPTERS.get_or_init(|| {
        let managers = Managers {
            keeper: MemoryAdapter::new(VaultProvider::Keeper),
            bitwarden: MemoryAdapter::new(VaultProvider::Bitwarden),
            onepassword: MemoryAdapter::new(VaultProvider::OnePassword),
            proton: MemoryAdapter::new(VaultProvider::ProtonPass),
            dashlane: MemoryAdapter::new(VaultProvider::Dashlane),
        };
        let mut registry = pill_vault_sync::ProviderRegistry::with_defaults();
        for adapter in [&managers.keeper, &managers.bitwarden, &managers.onepassword, &managers.proton, &managers.dashlane] {
            registry.register(Box::new(adapter.clone()));
        }
        pill_hub::vault_sync::set_hub_registry_for_tests(registry);
        managers
    })
}

/// Refused on its grant (no machine reached).
fn refused_on_grant(said: &str) -> bool {
    let why = reason(said);
    why.contains("approved ask") && !why.contains("machine")
}

/// Through its grant: refused only on the machine (none of the owner's
/// here).
fn through(said: &str) -> bool {
    let why = reason(said);
    why.contains("machine") && !why.contains("approved ask")
}

/// Who may fill a login, and where: every row of the matrix short of the
/// machine itself (none is the owner's here, so a fill that passes its
/// grant is refused on the machine, failing closed on a node the record
/// does not keep).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn who_may_fill_a_login_and_where() {
    let h = start_hub("vault-login-matrix").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Trips" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Log in" }));
    let elsewhere = member.created("thread.create", json!({ "project": project, "title": "Another" }));
    let login = json!({ "username": "me", "password": "hunter2-correct", "urls": ["https://github.com", "http://plain.example.com"] }).to_string();
    h.send("secret.save", json!({ "name": "GH_LOGIN", "kind": "password", "value": login })).await.expect("kept");
    let fill = |extra: Value| {
        let mut args = json!({ "login": "GH_LOGIN", "field": "password", "target": "T1", "node": UNKNOWN_NODE });
        if let (Some(map), Value::Object(more)) = (args.as_object_mut(), extra) {
            map.extend(more);
        }
        args
    };
    let mut worker = h.thread(&thread);

    // No grant, no ask: refused on its grant.
    let said = worker.cmd("secret.login_fill", fill(json!({}))).expect_err("no grant").to_string();
    assert!(refused_on_grant(&said) && !said.contains("hunter2"), "{said}");

    // A blanket grant to its project: through its grant, and refused on a
    // node the record does not keep (never sent anything).
    h.send("secret.set_policy", json!({ "secret": "GH_LOGIN", "projects": { project.as_str(): { "mode": "blanket" } } })).await.expect("granted");
    let said = worker.cmd("secret.login_fill", fill(json!({}))).expect_err("no machine").to_string();
    assert!(through(&said) && said.contains(pill_hub::vault::NOT_A_MACHINE_LOGIN), "{said}");
    // Narrowed to a domain it has no url under: nowhere to fill.
    h.send("secret.set_policy", json!({ "secret": "GH_LOGIN", "projects": { project.as_str(): { "mode": "blanket" } }, "allow_domains": ["gitlab.com"] })).await.expect("narrowed");
    let said = worker.cmd("secret.login_fill", fill(json!({}))).expect_err("narrowed away").to_string();
    assert!(said.contains("names no https site"), "{said}");
    h.send("secret.set_policy", json!({ "secret": "GH_LOGIN" })).await.expect("cleared");

    // An approved ask naming it, from the same thread: through.
    let raise = |worker: &mut Client, action: &str| {
        let raised = worker
            .cmd("ask.raise", json!({ "title": "Log in to GitHub", "context": "To open the settings.", "parts": [{ "id": "go", "kind": "approve", "action": action, "does": "Types the password.", "where": "github.com", "undo": "Sign out." }] }))
            .expect("raised");
        raised["output"]["ask"]["id"].as_str().unwrap().to_owned()
    };
    let yes = |ask: &str| json!({ "ask": ask, "part": "go", "value": { "kind": "yes" }, "through": "the app" });
    let ask = raise(&mut worker, "Fill `GH_LOGIN`.");
    let said = worker.cmd("secret.login_fill", fill(json!({ "ask": ask }))).expect_err("not answered yet").to_string();
    assert!(refused_on_grant(&said), "{said}");
    h.send("ask.answer", yes(&ask)).await.expect("approved");
    let said = worker.cmd("secret.login_fill", fill(json!({ "ask": ask }))).expect_err("no machine").to_string();
    assert!(through(&said), "{said}");
    // Another thread is never through on it.
    let said = h.thread(&elsewhere).cmd("secret.login_fill", fill(json!({ "ask": ask }))).expect_err("not its ask").to_string();
    assert!(refused_on_grant(&said), "{said}");
    // An ask naming another login is none for this one.
    let other = raise(&mut worker, "Fill `GL_LOGIN`.");
    h.send("ask.answer", yes(&other)).await.expect("approved");
    let said = worker.cmd("secret.login_fill", fill(json!({ "ask": other }))).expect_err("names another").to_string();
    assert!(refused_on_grant(&said), "{said}");
    // Withdrawn, it is none.
    let gone = raise(&mut worker, "Fill GH_LOGIN");
    worker.done("ask.withdraw", json!({ "ask": gone }));
    let said = worker.cmd("secret.login_fill", fill(json!({ "ask": gone }))).expect_err("withdrawn").to_string();
    assert!(refused_on_grant(&said), "{said}");
    // Past its 30 minutes, it is none.
    h.clock.advance(31 * 60 * 1000);
    let said = worker.cmd("secret.login_fill", fill(json!({ "ask": ask }))).expect_err("lapsed").to_string();
    assert!(refused_on_grant(&said), "{said}");

    // Kept from projects' lists with no grant: to a project's thread it is
    // as one not kept.
    h.send("secret.set_policy", json!({ "secret": "GH_LOGIN", "allow_projects_list": false })).await.expect("hidden");
    let said = worker.cmd("secret.login_fill", fill(json!({}))).expect_err("hidden").to_string();
    assert!(reason(&said).contains("no login is kept") && !reason(&said).contains("approved ask"), "{said}");
    h.send("secret.set_policy", json!({ "secret": "GH_LOGIN" })).await.expect("cleared");

    // A login with no https url is filled nowhere; a v1 login's one url is
    // its site.
    h.send("secret.save", json!({ "name": "PLAIN_LOGIN", "kind": "password", "value": json!({ "password": "pw-0123456789", "urls": ["http://plain.example.com"] }).to_string() })).await.expect("kept");
    let said = h.send("secret.login_fill", json!({ "login": "PLAIN_LOGIN", "field": "password", "target": "T1", "node": UNKNOWN_NODE })).await.expect_err("no https site");
    assert!(format!("{said:?}").contains("names no https site"), "{said:?}");
    h.send("secret.save", json!({ "name": "OLD_LOGIN", "kind": "password", "value": json!({ "username": "me", "password": "pw-0123456789", "url": "https://example.com" }).to_string() })).await.expect("kept");
    let said = h.send("secret.login_fill", json!({ "login": "OLD_LOGIN", "field": "password", "target": "T1", "node": UNKNOWN_NODE })).await.expect_err("no machine");
    assert!(format!("{said:?}").contains(pill_hub::vault::NOT_A_MACHINE_LOGIN), "{said:?}");
    h.hub.stop().await;
}

/// A source's default `blanket` grants the owner's assistant alone, and an
/// item's own policy governs over it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sources_blanket_is_the_assistants_alone_and_an_items_policy_governs() {
    let keeper = adapters().keeper.clone();
    let h = start_hub("vault-source-blanket").await;
    let assistant = assistant_thread(&h);
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Work" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Log in" }));
    let added = h.send("vault.source_add", json!({ "provider": "keeper", "label": "Keeper", "locality": "hub", "schedule": { "every": "manual" }, "default_policy": "blanket", "credential": "ksm-0123456789" })).await.expect("added");
    let id = serde_json::to_value(&added.output).unwrap()["id"].as_str().unwrap().to_owned();
    let salt_probe = ExternalItem::new("k1", "GitHub").with(|i| {
        i.password = "kp-secret-0123".into();
        i.urls = vec!["https://github.com".into()];
    });
    keeper.put_upstream(b"any", salt_probe);
    h.send("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.expect("synced");
    let fill = json!({ "login": "kp/github", "field": "password", "target": "T1", "node": UNKNOWN_NODE });
    let said = h.thread(&assistant).cmd("secret.login_fill", fill.clone()).expect_err("no machine").to_string();
    assert!(through(&said), "the assistant on its source's blanket: {said}");
    let said = h.thread(&thread).cmd("secret.login_fill", fill.clone()).expect_err("no grant").to_string();
    assert!(refused_on_grant(&said), "a project's thread is never granted by a source's default: {said}");
    // An item policy of its own governs over the source's blanket.
    h.send("secret.set_policy", json!({ "secret": "kp/github", "projects": { project.as_str(): { "mode": "blanket" } } })).await.expect("set");
    let said = h.thread(&assistant).cmd("secret.login_fill", fill.clone()).expect_err("its own policy").to_string();
    assert!(refused_on_grant(&said), "the item's policy grants the assistant nothing: {said}");
    let said = h.thread(&thread).cmd("secret.login_fill", fill).expect_err("no machine").to_string();
    assert!(through(&said), "{said}");
    h.hub.stop().await;
}

/// A login is never filled in a cloud sandbox, whatever its hello says.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_login_is_never_filled_in_a_cloud_sandbox() {
    const SANDBOX: &str = "nod_01JD0000000000000000000022";
    let h = start_hub("vault-login-sandbox").await;
    let mut member = h.client();
    member.done("node.pair", json!({ "id": SANDBOX, "name": "A sandbox", "public_key": pill_hub::keys::digest(&format!("key-of-{SANDBOX}")) }));
    h.send("secret.save", json!({ "name": "GH_LOGIN", "kind": "password", "value": json!({ "password": "hunter2-correct", "urls": ["https://github.com"] }).to_string() })).await.expect("kept");
    let address = format!("ws://{}", h.hub.node_address());
    let mut sandbox = StandIn::welcomed_in_sandbox(&address, SANDBOX, &format!("key-of-{SANDBOX}"), &["durable_steer", VAULT_LOGIN_FILL_FEATURE, VAULT_SYNC_FEATURE], "sbx_01JD0000000000000000000002").await;
    said_connected(&h.hub, &pill_proto::NodeId::parse(SANDBOX).unwrap()).await;
    let said = h.send("secret.login_fill", json!({ "login": "GH_LOGIN", "field": "password", "target": "T1", "node": SANDBOX })).await.expect_err("never in a sandbox");
    assert!(format!("{said:?}").contains(pill_hub::vault::NOT_A_MACHINE_LOGIN), "{said:?}");
    let sent = tokio::time::timeout(std::time::Duration::from_millis(400), sandbox.until("no fill", |frame| matches!(frame, HubFrame::VaultLoginFill(_)).then_some(()))).await;
    assert!(sent.is_err(), "a sandbox is sent nothing");
    sandbox.close().await;
    h.hub.stop().await;
}

/// A machine pool: the first machine online is sent the pull; one whose
/// line goes away before it answers is passed over for the next, which
/// answers, and is the source's active machine.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pool_passes_over_a_machine_that_went_away() {
    const FIRST: &str = "nod_01JD0000000000000000000031";
    const SECOND: &str = "nod_01JD0000000000000000000032";
    let h = start_hub("vault-pool-failover").await;
    let mut member = h.client();
    for (id, name) in [(FIRST, "MacBook Pro"), (SECOND, "Mac Studio")] {
        member.done("node.pair", json!({ "id": id, "name": name, "public_key": pill_hub::keys::digest(&format!("key-of-{id}")) }));
    }
    let address = format!("ws://{}", h.hub.node_address());
    let features = ["durable_steer", VAULT_SYNC_FEATURE];
    let mut first = match StandIn::hello_full(&address, FIRST, &format!("key-of-{FIRST}"), None, false, &features).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("{why}"),
    };
    let mut second = match StandIn::hello_full(&address, SECOND, &format!("key-of-{SECOND}"), None, false, &features).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("{why}"),
    };
    for id in [FIRST, SECOND] {
        let id = pill_proto::NodeId::parse(id).unwrap();
        said_connected_when(&h.hub, &id, VAULT_SYNC_FEATURE, |nodes| nodes.says(&id, VAULT_SYNC_FEATURE)).await;
    }
    let added = h
        .send("vault.source_add", json!({ "provider": "keepassxc", "label": "KeePassXC", "locality": "machine_pool", "machine_pool": [FIRST, SECOND], "schedule": { "every": "manual" }, "credential": "db-pass-0123", "settings": { "database_path": "/Users/me/vault.kdbx" }, "node_settings": { SECOND: { "database_path": "/Volumes/Studio/vault.kdbx" } } }))
        .await
        .expect("added");
    let source = serde_json::to_value(&added.output).unwrap()["id"].as_str().unwrap().to_owned();
    let way = h.hub.way.clone();
    let owner = Actor::Member { member: h.owner.clone() };
    let syncing = tokio::spawn(async move { way.send(owner, None, "vault.source_sync", json!({ "id": source, "mode": "pull" }), vec![]).await });
    // The first is sent it, with its settings, and goes away.
    let settings = first.until("the pull", |frame| if let HubFrame::VaultSyncPull(order) = frame { Some(order.settings.clone()) } else { None }).await;
    assert_eq!(settings.get("database_path").map(String::as_str), Some("/Users/me/vault.kdbx"));
    first.close().await;
    // The next is sent it, with its own path, and answers.
    let (id, settings) = second.until("the pull, passed over", |frame| if let HubFrame::VaultSyncPull(order) = frame { Some((order.id.clone(), order.settings.clone())) } else { None }).await;
    assert_eq!(settings.get("database_path").map(String::as_str), Some("/Volumes/Studio/vault.kdbx"), "a machine's own settings over the source's");
    let item = ExternalItem::new("e1", "Bank").with(|i| {
        i.password = "db-entry-0123".into();
        i.urls = vec!["https://bank.example.com".into()];
    });
    second.send(&NodeFrame::VaultSyncBatch(VaultSyncBatch { id, ok: true, items: vec![item], complete: true, supports_writeback: true, truncated: false, error: None })).await;
    let synced = syncing.await.unwrap().expect("synced");
    let output = serde_json::to_value(&synced.output).unwrap();
    assert_eq!((output["pulled"].as_u64(), output.get("error")), (Some(1), None), "{output}");
    let mut member = h.client();
    let ws = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    assert_eq!(ws["row"]["vault_sources"][0]["status"]["active_node"], json!(SECOND), "{ws}");
    assert!(!ws.to_string().contains("db-entry-0123") && !ws.to_string().contains("db-pass-0123"));
    second.close().await;
    h.hub.stop().await;
}


/// VS-1R: a login gone upstream (tombstoned) is filled for no one, the
/// owner included.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_tombstoned_login_is_filled_for_no_one() {
    let bitwarden = adapters().bitwarden.clone();
    let h = start_hub("vault-tombstoned-fill").await;
    let added = h.send("vault.source_add", json!({ "provider": "bitwarden", "label": "Bitwarden", "locality": "hub", "schedule": { "every": "manual" }, "credential": "bw-0123456789" })).await.expect("added");
    let id = serde_json::to_value(&added.output).unwrap()["id"].as_str().unwrap().to_owned();
    bitwarden.put_upstream(b"any", ExternalItem::new("b1", "Shop").with(|i| {
        i.password = "shop-secret-0123".into();
        i.urls = vec!["https://shop.example.com".into()];
    }));
    h.send("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.expect("synced");
    let fill = json!({ "login": "bw/shop", "field": "password", "target": "T1", "node": UNKNOWN_NODE });
    let said = h.send("secret.login_fill", fill.clone()).await.expect_err("no machine");
    assert!(format!("{said:?}").contains(pill_hub::vault::NOT_A_MACHINE_LOGIN), "live: through to the machine: {said:?}");
    bitwarden.remove_upstream("b1");
    h.send("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.expect("synced");
    let said = h.send("secret.login_fill", fill).await.expect_err("tombstoned");
    assert!(format!("{said:?}").contains("no login is kept"), "{said:?}");
    h.hub.stop().await;
}

/// VS-1R: a `secret` part never keeps a pasted value in a password
/// manager's namespace (its items are its sources' alone).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_asks_secret_is_never_kept_in_a_managers_namespace() {
    let h = start_hub("vault-ask-namespace").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Ops" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Deploy" }));
    let raised = h.thread(&thread).cmd(
        "ask.raise",
        json!({ "title": "A token", "context": "The deploy needs one.", "parts": [{ "id": "token", "kind": "secret", "name": "bw/deploy-token", "what": "A token the deploy runs with" }] }),
    );
    let Ok(raised) = raised else { return };
    let ask = raised["output"]["ask"]["id"].as_str().unwrap().to_owned();
    let said = h.send("ask.answer", json!({ "ask": ask, "part": "token", "value": { "kind": "given", "secret": "pasted-0123456789" }, "through": "the app" })).await.expect_err("namespace");
    assert!(format!("{said:?}").contains("namespace"), "{said:?}");
    assert!(!h.hub.keys.secret_names().iter().any(|(name, _)| name == "bw/deploy-token"), "nothing kept");
    h.hub.stop().await;
}

/// VS-1R: an ask answered yes by a member who is not the owner grants no
/// login's fill.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_yes_from_a_member_who_is_not_the_owner_grants_no_fill() {
    let (h, bea) = start_hub_with_bea("vault-login-not-owner").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Trips" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Log in" }));
    h.send("secret.save", json!({ "name": "GH_LOGIN", "kind": "password", "value": json!({ "password": "hunter2-correct", "urls": ["https://github.com"] }).to_string() })).await.expect("kept");
    let mut worker = h.thread(&thread);
    let raised = worker
        .cmd("ask.raise", json!({ "title": "Log in", "context": "To open settings.", "parts": [{ "id": "go", "kind": "approve", "action": "Fill GH_LOGIN", "does": "Types the password.", "where": "github.com", "undo": "Sign out." }] }))
        .expect("raised");
    let ask = raised["output"]["ask"]["id"].as_str().unwrap().to_owned();
    let answered = h.hub.way.send(Actor::Member { member: bea }, None, "ask.answer", json!({ "ask": ask, "part": "go", "value": { "kind": "yes" }, "through": "the app" }), vec![]).await;
    if answered.is_ok() {
        let said = worker.cmd("secret.login_fill", json!({ "login": "GH_LOGIN", "field": "password", "target": "T1", "node": UNKNOWN_NODE, "ask": ask })).expect_err("not the owner's yes").to_string();
        assert!(refused_on_grant(&said), "{said}");
    }
    h.hub.stop().await;
}

/// An `approve` part doing `action`, `required` or not.
fn approve(id: &str, action: &str, required: bool) -> Value {
    json!({ "id": id, "kind": "approve", "action": action, "does": "Does it once.", "where": "the shop's site", "undo": "Sign out.", "required": required })
}

/// The login the tests below use, with a TOTP key of its own.
const SHOP: &str = "SHOP_LOGIN";

/// A project's thread, with [`SHOP`] kept.
async fn shop_worker(h: &Hubbed) -> Client {
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Shop" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Log in" }));
    let login = json!({ "username": "me", "password": "hunter2-correct", "urls": ["https://shop.example.com"], "totp_uri": BANK_TOTP }).to_string();
    h.send("secret.save", json!({ "name": SHOP, "kind": "password", "value": login })).await.expect("kept");
    h.thread(&thread)
}

#[track_caller]
fn raise(worker: &mut Client, parts: Vec<Value>, together: bool) -> String {
    let raised = worker.cmd("ask.raise", json!({ "title": "Log in to the shop", "context": "To change the delivery address.", "parts": parts, "together": together })).expect("raised");
    raised["output"]["ask"]["id"].as_str().unwrap().to_owned()
}

async fn answer_as(h: &Hubbed, member: &MemberId, ask: &str, part: &str, kind: &str) {
    let args = json!({ "ask": ask, "part": part, "value": { "kind": kind }, "through": "the app" });
    h.hub.way.send(Actor::Member { member: member.clone() }, None, "ask.answer", args, vec![]).await.unwrap_or_else(|said| panic!("`{part}` answered {kind}: {said:?}"));
}

async fn answer(h: &Hubbed, ask: &str, part: &str, kind: &str) {
    answer_as(h, &h.owner, ask, part, kind).await;
}

/// A fill of `login` on `ask`: never done here, for want of a machine.
#[track_caller]
fn fill_said(worker: &mut Client, login: &str, ask: &str) -> String {
    worker.cmd("secret.login_fill", json!({ "login": login, "field": "password", "target": "T1", "node": UNKNOWN_NODE, "ask": ask })).expect_err("no machine to fill on").to_string()
}

fn code_of(worker: &mut Client, name: &str, ask: &str) -> Result<Value, Value> {
    worker.cmd("secret.totp_code", json!({ "name": name, "ask": ask }))
}

/// [`SHOP`]'s fill and its code are both refused on their grant.
#[track_caller]
fn both_refused(worker: &mut Client, ask: &str) {
    let said = fill_said(worker, SHOP, ask);
    assert!(refused_on_grant(&said), "{said}");
    let said = code_of(worker, SHOP, ask).expect_err("no code").to_string();
    assert!(refused_on_grant(&said), "{said}");
}

/// [`SHOP`]'s fill gets past its grant and its code is given: two uses.
#[track_caller]
fn both_allowed(worker: &mut Client, ask: &str) {
    let said = fill_said(worker, SHOP, ask);
    assert!(through(&said), "{said}");
    let given = code_of(worker, SHOP, ask).unwrap_or_else(|said| panic!("its code: {said}"));
    let code = given["output"]["code"].as_str().unwrap_or_else(|| panic!("no code: {given}"));
    assert!(code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()), "{given}");
}

/// Of an ask whose parts go together, an approved login is used (filled, or
/// its code given) only once every required part is answered, and a use
/// refused meanwhile counts for nothing; parts that do not go together are
/// used as each is approved.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_login_of_parts_that_go_together_waits_for_every_required_answer() {
    let h = start_hub("vault-login-together").await;
    let mut worker = shop_worker(&h).await;
    let parts = || vec![approve("login", "Fill `SHOP_LOGIN`.", true), approve("address", "Change the delivery address.", true), approve("news", "Leave the newsletter.", false)];

    let ask = raise(&mut worker, parts(), true);
    both_refused(&mut worker, &ask);
    answer(&h, &ask, "login", "yes").await;
    // More refused uses than an ask allows, and longer before the answer
    // than its uses last from the first: neither counts.
    for _ in 0..6 {
        both_refused(&mut worker, &ask);
    }
    h.clock.advance(6 * 60 * 1000);
    // Both required ones answered: the optional one holds nothing back, and
    // all ten uses are left.
    answer(&h, &ask, "address", "yes").await;
    for _ in 0..5 {
        both_allowed(&mut worker, &ask);
    }
    let said = fill_said(&mut worker, SHOP, &ask);
    assert!(reason(&said).contains("used already"), "{said}");
    let said = code_of(&mut worker, SHOP, &ask).expect_err("all used").to_string();
    assert!(reason(&said).contains("used already"), "{said}");

    // A no is an answer too: it holds the login's own yes back no more.
    let ask = raise(&mut worker, parts(), true);
    answer(&h, &ask, "login", "yes").await;
    both_refused(&mut worker, &ask);
    answer(&h, &ask, "address", "no").await;
    both_allowed(&mut worker, &ask);
    // And another part's yes is none for a login refused.
    let ask = raise(&mut worker, parts(), true);
    answer(&h, &ask, "login", "no").await;
    answer(&h, &ask, "address", "yes").await;
    both_refused(&mut worker, &ask);

    // Parts that do not go together are used as each is approved.
    let ask = raise(&mut worker, parts(), false);
    answer(&h, &ask, "login", "yes").await;
    both_allowed(&mut worker, &ask);
    h.hub.stop().await;
}

/// A login kept from projects' lists reads as one not kept while its ask's
/// parts wait on each other, in the very words of a login that is not there.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hidden_logins_wait_reads_as_a_login_not_kept() {
    let h = start_hub("vault-login-together-hidden").await;
    let mut worker = shop_worker(&h).await;
    h.send("secret.set_policy", json!({ "secret": SHOP, "allow_projects_list": false })).await.expect("hidden");
    let ask = raise(&mut worker, vec![approve("login", "Fill `SHOP_LOGIN`.", true), approve("address", "Change the delivery address.", true)], true);
    answer(&h, &ask, "login", "yes").await;

    let missing = "NO_SUCH_LOGIN";
    let (hidden, none) = (fill_said(&mut worker, SHOP, &ask), fill_said(&mut worker, missing, &ask));
    assert!(reason(&none).contains("no login is kept"), "{none}");
    assert_eq!(hidden.replace(SHOP, "X"), none.replace(missing, "X"));
    let hidden = code_of(&mut worker, SHOP, &ask).expect_err("hidden").to_string();
    let none = code_of(&mut worker, missing, &ask).expect_err("not kept").to_string();
    assert!(reason(&none).contains("no TOTP key is kept"), "{none}");
    assert_eq!(hidden.replace(SHOP, "X"), none.replace(missing, "X"));

    answer(&h, &ask, "address", "yes").await;
    both_allowed(&mut worker, &ask);
    h.hub.stop().await;
}

/// Each part naming the login is weighed on its own: another member's yes
/// to the first grants nothing, and never hides the owner's to the second.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn another_members_yes_never_hides_the_owners_to_a_later_part() {
    let (h, bea) = start_hub_with_bea("vault-login-two-members").await;
    let mut worker = shop_worker(&h).await;
    for together in [false, true] {
        let ask = raise(&mut worker, vec![approve("first", "Fill `SHOP_LOGIN`.", true), approve("second", "Fill `SHOP_LOGIN` again.", true)], together);
        answer_as(&h, &bea, &ask, "first", "yes").await;
        both_refused(&mut worker, &ask);
        answer(&h, &ask, "second", "yes").await;
        both_allowed(&mut worker, &ask);
    }
    // Every required part answered, but none naming it by the owner.
    let ask = raise(&mut worker, vec![approve("first", "Fill `SHOP_LOGIN`.", true), approve("address", "Change the delivery address.", true)], true);
    answer_as(&h, &bea, &ask, "first", "yes").await;
    answer(&h, &ask, "address", "yes").await;
    both_refused(&mut worker, &ask);
    h.hub.stop().await;
}

/// VS-1R: a login is never filled on an Agent-Managed server (attached by
/// a thread, run by an agent), whatever it says.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_login_is_never_filled_on_an_agent_managed_server() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    const CLOUD: &str = "hetzner-cloud";
    let h = start_hub("vault-login-agent-managed").await;
    let mut member = h.client();
    let project = member.created("project.create", json!({ "name": "Shop" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Run the shop" }));
    h.send("secret.save", json!({ "name": "SHOP_LOGIN", "kind": "password", "value": json!({ "password": "shop-pass-0123", "urls": ["https://shop.example.com"] }).to_string() })).await.expect("kept");
    h.send("secret.set_policy", json!({ "secret": "SHOP_LOGIN", "projects": { project.as_str(): { "mode": "blanket" } } })).await.expect("granted");
    member.done("integration.connect", json!({ "integration_id": CLOUD }));
    member.created("integration.profile_add", json!({ "integration_id": CLOUD, "name": "Work" }));
    let mut agent = h.thread(&thread);
    let sent = agent.cmd("agent_node.attach", json!({ "integration_id": CLOUD, "profile": "work", "label": "Shop box", "transport": "outbound_join", "host_display": "shop-1.lan", "purpose": "Serve the shop" })).expect("asked");
    let ask = sent["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask was raised: {sent}")).to_owned();
    let part = sent["output"]["ask"]["parts"][0]["id"].as_str().unwrap().to_owned();
    let answered = member.done("ask.answer", json!({ "ask": ask, "part": part, "value": { "kind": "yes" } }));
    let token = answered["output"]["token"].as_str().unwrap_or_else(|| panic!("no token: {answered}")).to_owned();
    let address = format!("ws://{}", h.hub.node_address());
    let server = pill_proto::NodeId::parse("nod_01JD0000000000000000000041").unwrap();
    let key = format!("{}0123456789abcdef", "m".repeat(24));
    {
        let (mut socket, _) = tokio_tungstenite::connect_async(&address).await.expect("the hub's port");
        let hello = json!({ "frame": "hello", "wire": pill_proto::wire::WIRE_VERSION, "node": server, "key": key, "engine": "stand-in", "version": "0", "join": token, "machine": "shop-1", "os": "Ubuntu 24.04" });
        socket.send(Message::Text(hello.to_string())).await.unwrap();
        loop {
            match tokio::time::timeout(std::time::Duration::from_secs(15), socket.next()).await.expect("an answer to the join") {
                Some(Ok(Message::Text(text))) => {
                    assert!(matches!(serde_json::from_str::<HubFrame>(&text), Ok(HubFrame::Welcome(_))), "not joined: {text}");
                    break;
                }
                Some(Ok(_)) => continue,
                other => panic!("not joined: {other:?}"),
            }
        }
    }
    let features = ["durable_steer", VAULT_LOGIN_FILL_FEATURE];
    let mut node = match StandIn::hello_full(&address, server.as_str(), &key, None, false, &features).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    said_connected_when(&h.hub, &server, VAULT_LOGIN_FILL_FEATURE, |nodes| nodes.says(&server, VAULT_LOGIN_FILL_FEATURE)).await;
    let said = agent.cmd("secret.login_fill", json!({ "login": "SHOP_LOGIN", "field": "password", "target": "T1", "node": server })).expect_err("never on an Agent-Managed server").to_string();
    assert!(reason(&said).contains(pill_hub::vault::NOT_A_MACHINE_LOGIN) && !said.contains("shop-pass"), "{said}");
    let sent = tokio::time::timeout(std::time::Duration::from_millis(400), node.until("no fill", |frame| matches!(frame, HubFrame::VaultLoginFill(_)).then_some(()))).await;
    assert!(sent.is_err(), "an Agent-Managed server is sent no fill");
    node.close().await;
    h.hub.stop().await;
}


/// VS-1R P2-1: a write-back a machine answers `timed_out` (a person not at
/// its Touch ID) is counted once and backed off, its source told
/// `timed_out`: never retried at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_machines_timed_out_writeback_is_counted_and_backed_off() {
    use pill_proto::wire::VaultSyncPushed;
    const MAC: &str = "nod_01JD0000000000000000000051";
    let h = start_hub("vault-node-timeout").await;
    let mut member = h.client();
    member.done("node.pair", json!({ "id": MAC, "name": "MacBook Pro", "public_key": pill_hub::keys::digest(&format!("key-of-{MAC}")) }));
    let address = format!("ws://{}", h.hub.node_address());
    let mut mac = match StandIn::hello_full(&address, MAC, &format!("key-of-{MAC}"), None, false, &["durable_steer", VAULT_SYNC_FEATURE]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("{why}"),
    };
    let id = pill_proto::NodeId::parse(MAC).unwrap();
    said_connected_when(&h.hub, &id, VAULT_SYNC_FEATURE, |nodes| nodes.says(&id, VAULT_SYNC_FEATURE)).await;
    let added = h
        .send("vault.source_add", json!({ "provider": "keepassxc", "label": "KeePassXC", "locality": "machine_pool", "machine_pool": [MAC], "direction": "two_way", "schedule": { "every": "manual" }, "credential": "db-pass-0123" }))
        .await
        .expect("added");
    let source = serde_json::to_value(&added.output).unwrap()["id"].as_str().unwrap().to_owned();
    let sync = |mode: &'static str| {
        let (way, owner, source) = (h.hub.way.clone(), Actor::Member { member: h.owner.clone() }, source.clone());
        tokio::spawn(async move { way.send(owner, None, "vault.source_sync", json!({ "id": source, "mode": mode }), vec![]).await })
    };
    let pulling = sync("pull");
    let pull_id = mac.until("the pull", |frame| if let HubFrame::VaultSyncPull(order) = frame { Some(order.id.clone()) } else { None }).await;
    let item = ExternalItem::new("k1", "Bank").with(|i| {
        i.password = "kdbx-entry-0123".into();
        i.urls = vec!["https://bank.example.com".into()];
        i.external_hash = "rev-1".into();
    });
    mac.send(&NodeFrame::VaultSyncBatch(VaultSyncBatch { id: pull_id, ok: true, items: vec![item], complete: true, supports_writeback: true, truncated: false, error: None })).await;
    pulling.await.unwrap().expect("pulled");
    let local = json!({ "username": "me", "password": "local-0123", "urls": ["https://bank.example.com"] }).to_string();
    h.send("secret.save", json!({ "name": "kpx/bank", "kind": "password", "value": local, "replace": true })).await.expect("owed");
    let pushing = sync("push");
    let push_id = mac.until("the write-back", |frame| if let HubFrame::VaultSyncPush(order) = frame { Some(order.id.clone()) } else { None }).await;
    mac.send(&NodeFrame::VaultSyncPushed(VaultSyncPushed { id: push_id, ok: false, result: None, error: Some("timed_out".into()) })).await;
    let pushed = serde_json::to_value(&pushing.await.unwrap().expect("ran").output).unwrap();
    assert_eq!(pushed["error"], json!("timed_out"), "{pushed}");
    let owed = h.hub.keys.writebacks(&source);
    assert_eq!((owed.len(), owed[0].attempts, owed[0].last_error.as_deref()), (1, 1, Some("timed_out")));
    let ws = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    assert_eq!(ws["row"]["vault_sources"][0]["status"]["last_error_code"], json!("timed_out"), "{ws}");
    // The scheduler leaves it be within its backoff: nothing more is sent.
    h.hub.way.vault_sync_tick().await;
    let again = tokio::time::timeout(std::time::Duration::from_millis(400), mac.until("no second write-back", |frame| matches!(frame, HubFrame::VaultSyncPush(_)).then_some(()))).await;
    assert!(again.is_err(), "never resent at once");
    mac.close().await;
    h.hub.stop().await;
}

/// A secret list read as the member or a thread reads it.
fn listed(client: &mut Client, name: &str) -> Value {
    let answer = client.ask(json!({ "do": "read", "name": "secrets.list", "args": {} }));
    assert_eq!(answer["ok"], true, "{answer}");
    answer["result"]["secrets"].as_array().unwrap().iter().find(|secret| secret["name"] == name).cloned().unwrap_or_else(|| panic!("`{name}` is not listed: {answer}"))
}

fn source_id(added: &Applied) -> String {
    serde_json::to_value(&added.output).unwrap()["id"].as_str().unwrap().to_owned()
}

const BANK_TOTP: &str = "otpauth://totp/Bank:me?secret=JBSWY3DPEHPK3PXP&issuer=Bank";

/// VS-1R2 P1-3: a synced login changed from Settings (its password alone;
/// its notes and TOTP key are never shown there, so left out) keeps both,
/// here and upstream: its write-back names the password alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_synced_logins_change_keeps_its_notes_and_totp_key() {
    let onepassword = adapters().onepassword.clone();
    let h = start_hub("vault-synced-save-keeps").await;
    let added = h.send("vault.source_add", json!({ "provider": "onepassword", "label": "1Password", "locality": "hub", "direction": "two_way", "schedule": { "every": "manual" }, "credential": "ops-0123456789" })).await.expect("added");
    let id = source_id(&added);
    onepassword.put_upstream(
        b"any",
        ExternalItem::new("o1", "Bank").with(|i| {
            i.username = "me@example.com".into();
            i.password = "bank-secret-0123".into();
            i.urls = vec!["https://bank.example.com".into()];
            i.totp_uri = Some(BANK_TOTP.into());
            i.notes = Some("PIN hint: the old house".into());
        }),
    );
    h.send("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.expect("pulled");
    h.send("secret.totp_code", json!({ "name": "1p/bank" })).await.expect("its TOTP key gives a code");
    let change = json!({ "username": "me@example.com", "password": "bank-secret-4567", "urls": ["https://bank.example.com"] }).to_string();
    h.send("secret.save", json!({ "name": "1p/bank", "kind": "password", "value": change, "replace": true })).await.expect("changed");
    // Kept here: its TOTP key still gives a code, and is told of.
    h.send("secret.totp_code", json!({ "name": "1p/bank" })).await.expect("its TOTP key is kept");
    let mut member = h.client();
    let entry = listed(&mut member, "1p/bank");
    assert_eq!(entry["meta"]["has_totp"], true, "{entry}");
    assert_eq!(entry["sync_state"], "pending", "{entry}");
    // Upstream's notes and key changed meanwhile on the revision the hub
    // last saw: a write-back naming either would write over it.
    {
        let mut vault = onepassword.vault.lock().unwrap();
        let item = vault.items.get_mut("o1").unwrap();
        item.notes = Some("upstream's own".into());
        item.totp_uri = Some("otpauth://totp/Bank:me?secret=KRSXG5CTMVRXEZLU&issuer=Bank".into());
    }
    let pushed = h.send("vault.source_sync", json!({ "id": id, "mode": "push" })).await.expect("pushed");
    assert_eq!(serde_json::to_value(&pushed.output).unwrap()["pushed"], 1, "{:?}", pushed.output);
    let upstream = onepassword.vault.lock().unwrap().items["o1"].clone();
    assert_eq!(upstream.password, "bank-secret-4567", "the password is written back");
    assert_eq!(upstream.notes.as_deref(), Some("upstream's own"), "its notes are not named: never written over");
    assert_eq!(upstream.totp_uri.as_deref(), Some("otpauth://totp/Bank:me?secret=KRSXG5CTMVRXEZLU&issuer=Bank"), "its TOTP key is not named");
    h.hub.stop().await;
}

/// VS-1R2 P1-1: a login (or a TOTP key) narrowed to `ask_each_time` from
/// its source's `blanket` keeps its own policy (told so, and used only on an
/// approved ask) until the owner clears it back to its source's default.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_synced_login_narrowed_from_its_sources_blanket_asks_each_time() {
    let proton = adapters().proton.clone();
    let h = start_hub("vault-narrowed-login").await;
    let assistant = assistant_thread(&h);
    let added = h.send("vault.source_add", json!({ "provider": "proton_pass", "label": "Proton", "locality": "hub", "schedule": { "every": "manual" }, "default_policy": "blanket", "credential": "pp-0123456789" })).await.expect("added");
    let id = source_id(&added);
    proton.put_upstream(
        b"any",
        ExternalItem::new("p1", "Forum").with(|i| {
            i.password = "forum-secret-0123".into();
            i.urls = vec!["https://forum.example.com".into()];
        }),
    );
    // A TOTP key alone (no password): a synced TOTP item.
    proton.put_upstream(b"any", ExternalItem::new("p2", "Codes").with(|i| i.totp_uri = Some(BANK_TOTP.into())));
    h.send("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.expect("pulled");
    let fill = json!({ "login": "pp/forum", "field": "password", "target": "T1", "node": UNKNOWN_NODE });
    let said = h.thread(&assistant).cmd("secret.login_fill", fill.clone()).expect_err("no machine").to_string();
    assert!(through(&said), "on its source's blanket: {said}");
    assert_eq!(listed(&mut h.thread(&assistant), "pp/forum")["policy"]["mode"], "blanket");
    // Narrowed: kept, never let go as a policy that grants nothing.
    let narrowed = h.send("secret.set_policy", json!({ "secret": "pp/forum", "assistant": { "mode": "ask_each_time" } })).await.expect("narrowed");
    assert_eq!(narrowed.output, pill_proto::Output::Done, "kept, not skipped");
    assert_eq!(listed(&mut h.thread(&assistant), "pp/forum")["policy"]["mode"], "ask_each_time");
    assert_eq!(listed(&mut h.client(), "pp/forum")["policy"]["assistant"]["mode"], "ask_each_time", "the member is told its own policy");
    let said = h.thread(&assistant).cmd("secret.login_fill", fill.clone()).expect_err("asked").to_string();
    assert!(refused_on_grant(&said), "its own policy asks each time: {said}");
    // A login kept nowhere is no policy's.
    let refused = h.send("secret.set_policy", json!({ "secret": "pp/nothing", "assistant": { "mode": "ask_each_time" } })).await.expect_err("no such login");
    assert!(format!("{refused:?}").contains("no card or login is kept"), "{refused:?}");
    // Cleared: its source's default again.
    h.send("secret.set_policy", json!({ "secret": "pp/forum", "clear": true })).await.expect("cleared");
    let said = h.thread(&assistant).cmd("secret.login_fill", fill).expect_err("no machine").to_string();
    assert!(through(&said), "its source's blanket again: {said}");
    // A synced TOTP key is narrowed the same way (Review 1 P2-2).
    let code = json!({ "name": "pp/codes" });
    h.thread(&assistant).cmd("secret.totp_code", code.clone()).unwrap_or_else(|said| panic!("on its source's blanket: {said}"));
    let refused = h.send("secret.set_policy", json!({ "secret": "pp/codes", "allow_domains": ["example.com"] })).await.expect_err("a TOTP key has no fills");
    assert!(format!("{refused:?}").contains("a TOTP key has none"), "{refused:?}");
    let narrowed = h.send("secret.set_policy", json!({ "secret": "pp/codes", "assistant": { "mode": "ask_each_time" } })).await.expect("narrowed");
    assert_eq!(narrowed.output, pill_proto::Output::Done, "kept, not skipped");
    assert_eq!(listed(&mut h.thread(&assistant), "pp/codes")["policy"]["mode"], "ask_each_time");
    let said = h.thread(&assistant).cmd("secret.totp_code", code.clone()).expect_err("asked").to_string();
    assert!(refused_on_grant(&said), "its own policy asks each time: {said}");
    h.send("secret.set_policy", json!({ "secret": "pp/codes", "clear": true })).await.expect("cleared");
    h.thread(&assistant).cmd("secret.totp_code", code).unwrap_or_else(|said| panic!("its source's blanket again: {said}"));
    h.hub.stop().await;
}

/// VS-1R2 P2-4: the member is told when upstream last changed an item and
/// whether upstream deleted it (one edited here meanwhile, a conflict, or
/// one kept for the grace), never of one deleted here; never a value.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_member_is_told_what_upstream_deleted() {
    const UPDATED: i64 = T0 - 60_000;
    let dashlane = adapters().dashlane.clone();
    let h = start_hub("vault-upstream-deleted").await;
    let added = h.send("vault.source_add", json!({ "provider": "dashlane", "label": "Dashlane", "locality": "hub", "direction": "two_way", "schedule": { "every": "manual" }, "credential": "dcli-0123456789" })).await.expect("added");
    let id = source_id(&added);
    for (external, label) in [("d1", "Mail"), ("d2", "Shop"), ("d3", "News")] {
        dashlane.put_upstream(
            b"any",
            ExternalItem::new(external, label).with(|i| {
                i.password = format!("{external}-secret-0123");
                i.urls = vec![format!("https://{}.example.com", label.to_lowercase())];
                i.external_updated_at = Some(UPDATED);
            }),
        );
    }
    h.send("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.expect("pulled");
    let mut member = h.client();
    let mail = listed(&mut member, "dl/mail");
    assert_eq!(mail["external_updated_at"], UPDATED, "{mail}");
    assert!(mail.get("upstream_deleted").is_none(), "live: {mail}");
    // Edited here, then deleted upstream with another; a third deleted here.
    let local = json!({ "password": "mail-local-edit", "urls": ["https://mail.example.com"] }).to_string();
    h.send("secret.save", json!({ "name": "dl/mail", "kind": "password", "value": local, "replace": true })).await.expect("edited");
    h.send("secret.delete", json!({ "name": "dl/news" })).await.expect("deleted here");
    dashlane.remove_upstream("d1");
    dashlane.remove_upstream("d2");
    h.send("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.expect("pulled");
    let mail = listed(&mut member, "dl/mail");
    assert_eq!((mail["sync_state"].as_str(), mail["upstream_deleted"].as_bool()), (Some("conflict"), Some(true)), "{mail}");
    assert_eq!(mail["external_updated_at"], UPDATED, "{mail}");
    let shop = listed(&mut member, "dl/shop");
    assert_eq!((shop["sync_state"].as_str(), shop["upstream_deleted"].as_bool()), (Some("tombstoned"), Some(true)), "{shop}");
    let news = listed(&mut member, "dl/news");
    assert!(news.get("upstream_deleted").is_none(), "deleted here, not there: {news}");
    let all = member.ask(json!({ "do": "read", "name": "secrets.list", "args": {} })).to_string();
    for value in ["mail-local-edit", "d1-secret-0123", "d2-secret-0123"] {
        assert!(!all.contains(value), "never a value");
    }
    h.hub.stop().await;
}
