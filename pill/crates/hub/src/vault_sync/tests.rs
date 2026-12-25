//! Password manager sync (VS-1): the reconciler on `keys.db` alone, and the
//! whole path on a hub (a source connected, synced through the hub's own
//! adapter, written back, conflicted and settled, tombstoned; a machine
//! pool all away owing its pull), never a value in the record.

use super::*;
use pill_proto::vault::{SyncSchedule, VaultProvider, VaultSourceScope};
use serde_json::{json, Value};

const SALT: &[u8] = b"a-source-fingerprint-key-32bytes";
const SEED: &str = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

/// A pull reconciled with no key of the vault's, as a scheduled one is.
fn reconcile(keys: &Keys, source: &VaultSource, salt: &[u8], items: &[ExternalItem], complete: bool, allow_mass: bool, now: Millis) -> Result<Reconciled, String> {
    super::reconcile(keys, source, &PulledItems { salt, items, complete }, allow_mass, None, now)
}

fn scratch(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("pill-hub-vault-sync-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn source(direction: SyncDirection) -> VaultSource {
    VaultSource {
        id: "vs_test".into(),
        provider: VaultProvider::Bitwarden,
        label: "Bitwarden".into(),
        mode: SyncMode::Mirror,
        direction,
        schedule: SyncSchedule::Manual,
        locality: SyncLocality::Hub,
        machine_pool: Vec::new(),
        scope: VaultSourceScope::default(),
        default_policy: v::GrantMode::AskEachTime,
        paused: false,
        has_credential: false,
        settings: Default::default(),
        node_settings: Default::default(),
        created_at: 0,
        status: VaultSourceStatus::default(),
    }
}

/// The hub's adapters for every test here, set once (they share one
/// process), one in-memory manager per test so none sees another's items:
/// Bitwarden (the whole path), Proton Pass (backoff), Dashlane (a push that
/// times out), Keeper (a manual source) and 1Password (`keep_items`, and a
/// login deleted upstream: each its own item, neither counting the other's).
/// Each runs where the real one does.
struct Adapters {
    bitwarden: pill_vault_sync::memory::MemoryAdapter,
    proton: pill_vault_sync::memory::MemoryAdapter,
    dashlane: pill_vault_sync::memory::MemoryAdapter,
    keeper: pill_vault_sync::memory::MemoryAdapter,
    onepassword: pill_vault_sync::memory::MemoryAdapter,
    apple: pill_vault_sync::memory::MemoryAdapter,
}

fn adapters() -> &'static Adapters {
    static ADAPTERS: std::sync::OnceLock<Adapters> = std::sync::OnceLock::new();
    ADAPTERS.get_or_init(|| {
        let made = Adapters {
            bitwarden: pill_vault_sync::memory::MemoryAdapter::new(VaultProvider::Bitwarden).runs_only_at(SyncLocality::Hub),
            proton: pill_vault_sync::memory::MemoryAdapter::new(VaultProvider::ProtonPass).runs_only_at(SyncLocality::Hub),
            dashlane: pill_vault_sync::memory::MemoryAdapter::new(VaultProvider::Dashlane),
            keeper: pill_vault_sync::memory::MemoryAdapter::new(VaultProvider::Keeper).runs_only_at(SyncLocality::Hub),
            onepassword: pill_vault_sync::memory::MemoryAdapter::new(VaultProvider::OnePassword),
            apple: pill_vault_sync::memory::MemoryAdapter::new(VaultProvider::ApplePasswords).runs_only_at(SyncLocality::MachinePool),
        };
        let mut registry = pill_vault_sync::ProviderRegistry::with_defaults();
        for adapter in [&made.bitwarden, &made.proton, &made.dashlane, &made.keeper, &made.onepassword, &made.apple] {
            registry.register(Box::new(adapter.clone()));
        }
        set_hub_registry_for_tests(registry);
        made
    })
}

/// A stand-in that ran where the real adapter does not would pass what a
/// hub refuses.
#[test]
fn each_stand_in_runs_where_the_real_adapter_does() {
    let real = pill_vault_sync::ProviderRegistry::with_defaults();
    let made = adapters();
    for stand_in in [&made.bitwarden, &made.proton, &made.dashlane, &made.keeper, &made.onepassword, &made.apple] {
        let (ours, theirs) = (vs::VaultSyncAdapter::capabilities(stand_in), real.get(stand_in.provider).unwrap().capabilities());
        for locality in [SyncLocality::Hub, SyncLocality::MachinePool] {
            assert_eq!(ours.runs_at(locality), theirs.runs_at(locality), "{:?} at {locality:?}", stand_in.provider);
        }
    }
}

fn login(id: &str, label: &str, password: &str) -> ExternalItem {
    ExternalItem::new(id, label).with(|i| {
        i.kind = SecretKind::Password;
        i.username = "alice@example.com".into();
        i.password = password.into();
        i.urls = vec![format!("https://{}.com/login", label.to_lowercase())];
    })
}

/// Every case of a pull, on `keys.db` alone: new, unchanged, changed
/// upstream, changed here (owed), changed on both (a conflict, never
/// clobbered), the same change on both (settled), gone (tombstoned at once,
/// unusable) and back (restored), and let go after its grace.
#[test]
fn a_pull_reconciles_every_case_without_clobbering() {
    let dir = scratch("reconcile");
    let keys = Keys::open(&dir.join("keys.db"), &dir.join("local.key")).unwrap();
    let src = source(SyncDirection::TwoWay);
    let first = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "one"), login("b", "GitLab", "two")], true, false, 1_000).unwrap();
    assert_eq!((first.pulled, first.added), (2, 2));
    let a = keys.synced_name_of("vs_test", "a").unwrap();
    assert_eq!(a, "bw/github");
    let prov = keys.provenance(&a).unwrap();
    assert_eq!((prov.sync_state, prov.read_only, prov.synced_at), (SyncState::Synced, false, Some(1_000)));
    assert!(prov.synced_hash.as_deref().unwrap().starts_with("h1:"));
    // A second item of one name is told apart; a hand-kept name is never taken.
    let twin = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "one"), login("b", "GitLab", "two"), login("c", "GitHub", "three")], true, false, 1_100).unwrap();
    assert_eq!(twin.added, 1);
    assert!(keys.synced_name_of("vs_test", "c").unwrap().starts_with("bw/github-"));

    // Unchanged.
    let again = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "one"), login("b", "GitLab", "two"), login("c", "GitHub", "three")], true, false, 2_000).unwrap();
    assert_eq!((again.unchanged, again.changed, again.added), (3, 0, 0));

    // Changed upstream only: written over.
    let changed = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "one-b"), login("b", "GitLab", "two"), login("c", "GitHub", "three")], true, false, 3_000).unwrap();
    assert_eq!(changed.changed, 1);
    let sealed = keys.try_secret_raw(&a).unwrap().unwrap().0;
    assert!(sealed.contains("one-b"));

    // Changed here only (a pending write-back): kept.
    let mut pending = keys.provenance(&a).unwrap();
    pending.sync_state = SyncState::Pending;
    keys.set_provenance(&a, &pending).unwrap();
    let local = r#"{"v":2,"kind":"password","username":"alice@example.com","password":"mine","urls":["https://github.com/login"]}"#;
    let typed = keys.secret_typed(&a).unwrap();
    keys.put_synced_secret(&a, local, 3_500, &typed, &pending).unwrap();
    keys.queue_writeback("vs_test", &a, "upsert", None, 3_500).unwrap();
    let kept = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "one-b"), login("b", "GitLab", "two"), login("c", "GitHub", "three")], true, false, 4_000).unwrap();
    assert_eq!(kept.conflicts, 0);
    assert!(keys.try_secret_raw(&a).unwrap().unwrap().0.contains("mine"), "the local change is kept");
    assert_eq!(keys.provenance(&a).unwrap().sync_state, SyncState::Pending);

    // Changed on both sides: a conflict, the local value never clobbered.
    let conflict = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "theirs"), login("b", "GitLab", "two"), login("c", "GitHub", "three")], true, false, 5_000).unwrap();
    assert_eq!(conflict.conflicts, 1);
    assert_eq!(keys.provenance(&a).unwrap().sync_state, SyncState::Conflict);
    assert!(keys.try_secret_raw(&a).unwrap().unwrap().0.contains("mine"));
    assert_eq!(counts(&keys, "vs_test").1, 1);

    // The same change on both: settled, the write-back let go.
    let settled = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "mine"), login("b", "GitLab", "two"), login("c", "GitHub", "three")], true, false, 6_000).unwrap();
    assert_eq!((settled.conflicts, settled.unchanged), (0, 3));
    assert_eq!(keys.provenance(&a).unwrap().sync_state, SyncState::Synced);
    assert!(keys.writebacks("vs_test").is_empty());

    // Gone upstream (complete listing): tombstoned at once.
    let gone = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "mine"), login("c", "GitHub", "three")], true, false, 7_000).unwrap();
    assert_eq!(gone.tombstoned, 1);
    let b = keys.synced_name_of("vs_test", "b").unwrap();
    assert!(keys.provenance(&b).unwrap().tombstoned());
    assert_eq!(counts(&keys, "vs_test").0, 2, "a tombstoned item is no live item");
    // An incomplete listing tombstones nothing.
    let partial = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "mine")], false, false, 7_100).unwrap();
    assert_eq!(partial.tombstoned, 0);
    // Back within its grace: restored.
    let back = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "mine"), login("b", "GitLab", "two"), login("c", "GitHub", "three")], true, false, 8_000).unwrap();
    assert_eq!(back.restored, 1);
    assert!(!keys.provenance(&b).unwrap().tombstoned());
    // Gone again, and past the 7-day grace: let go.
    reconcile(&keys, &src, SALT, &[login("a", "GitHub", "mine"), login("c", "GitHub", "three")], true, false, 9_000).unwrap();
    let pruned = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "mine"), login("c", "GitHub", "three")], true, false, 9_000 + v::VAULT_TOMBSTONE_GRACE_MS).unwrap();
    assert_eq!(pruned.pruned, vec![b.clone()]);
    assert!(!keys.secret_kept(&b));
}

/// A scope narrows what is taken; a pull-only source's items are read
/// only; an item with nothing to keep is skipped; a login's TOTP key rides
/// with it, its code computed on the hub.
#[test]
fn a_pull_keeps_scope_read_only_and_a_logins_totp() {
    let dir = scratch("scope");
    let keys = Keys::open(&dir.join("keys.db"), &dir.join("local.key")).unwrap();
    let mut src = source(SyncDirection::PullOnly);
    src.scope.allow_domains = vec!["github.com".into(), "gitlab.com".into()];
    src.scope.deny_domains = vec!["gitlab.com".into()];
    let mut with_totp = login("a", "GitHub", "one");
    with_totp.totp_uri = Some(format!("otpauth://totp/GitHub:alice?secret={SEED}&issuer=GitHub"));
    let outside = login("x", "Other", "pw").with(|i| i.urls = vec!["https://other.org".into()]);
    let empty = ExternalItem::new("e", "Note").with(|i| i.urls = vec!["https://notes.github.com".into()]);
    let done = reconcile(&keys, &src, SALT, &[with_totp, login("b", "GitLab", "two"), outside, empty], true, false, 1_000).unwrap();
    assert_eq!((done.added, done.skipped), (1, 3), "{done:?}");
    let name = keys.synced_name_of("vs_test", "a").unwrap();
    assert!(keys.provenance(&name).unwrap().read_only);
    let typed = keys.secret_typed(&name).unwrap();
    assert_eq!(typed.meta.as_ref().unwrap()["has_totp"], json!(true));
    assert_eq!(typed.meta.as_ref().unwrap()["domains"], json!(["github.com"]));
    let sealed = keys.try_secret_raw(&name).unwrap().unwrap().0;
    let (code, valid) = crate::vault::password_totp_code(&sealed, 1_700_000_000_000).unwrap();
    assert_eq!(code.len(), 6);
    assert!(valid <= 30);
    assert!(!typed.meta.unwrap().to_string().contains(SEED), "the seed is never metadata");
}

/// `Password` v1 and v2 payloads both read, a login's fields open one at a
/// time, and its TOTP code is the same one its key gives on its own.
#[test]
fn password_v1_and_v2_with_an_embedded_totp() {
    let v1 = crate::vault::parse(SecretKind::Password, r#"{"username":"me","password":"hunter2","url":"https://example.com"}"#, None, &[]).unwrap();
    assert!(v1.value.contains(r#""v":2"#), "kept as v2");
    assert_eq!(&*crate::vault::login_field(&v1.value, v::LoginField::Password, 0).unwrap(), "hunter2");
    assert_eq!(&*crate::vault::login_field(r#"{"v":1,"kind":"password","username":"me","password":"old","url":"https://example.com"}"#, v::LoginField::Password, 0).unwrap(), "old", "a v1 sealed login still opens");
    assert!(crate::vault::login_field(&v1.value, v::LoginField::Totp, 0).is_err(), "no TOTP key kept");
    let raw = json!({ "username": "me", "password": "pw", "urls": ["https://github.com", "api.github.com"], "totp_uri": format!("otpauth://totp/GitHub:me?secret={SEED}") }).to_string();
    let v2 = crate::vault::parse(SecretKind::Password, &raw, Some("GitHub"), &[]).unwrap();
    let meta = v2.typed.meta.clone().unwrap();
    assert_eq!(meta["urls"], json!(["https://github.com/", "https://api.github.com/"]));
    assert_eq!(meta["domains"], json!(["github.com"]));
    assert_eq!(meta["has_totp"], json!(true));
    let totp = crate::vault::parse(SecretKind::Totp, SEED, None, &[]).unwrap();
    let at = 1_700_000_000_000;
    assert_eq!(crate::vault::password_totp_code(&v2.value, at).unwrap(), crate::vault::totp_code(&totp.value, at).unwrap());
    assert_eq!(*crate::vault::login_field(&v2.value, v::LoginField::Totp, at).unwrap(), crate::vault::totp_code(&totp.value, at).unwrap().0);
    assert!(crate::vault::parse(SecretKind::Password, r#"{"password":"pw","totp_uri":"otpauth://hotp/x?secret=AAAA"}"#, None, &[]).is_err(), "a bad TOTP key is refused");
    assert!(crate::vault::parse(SecretKind::Password, r#"{"password":"pw","urls":["javascript:alert(1)"]}"#, None, &[]).is_err());
}

// ------------------------------------------------------------ on a hub

struct Hub {
    hub: crate::Hub,
    member: Actor,
    _dir: std::path::PathBuf,
}

impl Hub {
    async fn start(name: &str) -> Hub {
        let dir = scratch(name);
        let clock = std::sync::Arc::new(crate::ManualClock::at(1_900_000_000_000));
        let mut config = crate::Config::at(&dir);
        config.master_key = Some(crate::keys::Kek::from_hex(&"02".repeat(32)).unwrap());
        let owner = crate::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
        let hub = crate::Hub::start(config, clock).await.unwrap();
        Hub { hub, member: Actor::Member { member: owner }, _dir: dir }
    }

    async fn send(&self, actor: &Actor, name: &str, args: Value) -> Result<Applied, Rejected> {
        self.hub.way.send(actor.clone(), None, name, args, vec![]).await
    }

    async fn owner(&self, name: &str, args: Value) -> Result<Applied, Rejected> {
        self.send(&self.member, name, args).await
    }

    async fn workspace(&self) -> Workspace {
        self.hub.way.record.read(|store| store.find::<Workspace>(WORKSPACE_KEY)).await.unwrap().unwrap()
    }

    async fn list(&self, args: Value) -> Value {
        self.list_as(&self.member, args).await
    }

    async fn list_as(&self, actor: &Actor, args: Value) -> Value {
        let with = crate::registry::ReadWith { now: crate::now_ms(), transcripts: None, past: None, places: None, way: Some(self.hub.way.as_ref()), stores: None, decider: None, outbox: None };
        crate::reads::read(&self.hub.way.record, &with, actor, "secrets.list", args).await.unwrap()
    }
}

/// The whole path on a hub, through the hub's own adapter (an in-memory
/// manager standing in for Bitwarden): connected by the owner alone, its
/// credential sealed and never in the record; synced, listed with its
/// provenance and narrowed; a login's TOTP code; a local change written
/// back; a conflict settled each way; an upstream delete tombstoned and
/// refused at once; disconnected with its items.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hub_source_syncs_writes_back_and_settles_without_a_value_in_the_record() {
    let adapter = adapters().bitwarden.clone();
    let h = Hub::start("hub-path").await;

    // Owner-only, before anything is read.
    let project = match h.owner("project.create", json!({ "name": "Trips" })).await.unwrap().output {
        Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let thread = match h.owner("thread.create", json!({ "project": project, "title": "Log in" })).await.unwrap().output {
        Output::Created { row } => pill_proto::ThreadId::parse(&row.id).unwrap(),
        other => panic!("{other:?}"),
    };
    let agent = Actor::Thread { thread: thread.clone() };
    let refused = h.send(&agent, "vault.source_add", json!({ "provider": "bitwarden", "label": "Mine", "locality": "hub" })).await.expect_err("never a thread's");
    assert!(!format!("{refused:?}").is_empty());

    let added = h
        .owner("vault.source_add", json!({ "provider": "bitwarden", "label": "Bitwarden", "locality": "hub", "direction": "two_way", "schedule": { "every": "manual" }, "credential": "bw-api-key-0123456789" }))
        .await
        .unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!("{:?}", added.output) };
    assert!(v::source_id_ok(&id), "{id}");
    let ws = h.workspace().await;
    let row = serde_json::to_string(&ws).unwrap();
    assert!(!row.contains("bw-api-key"), "no credential in the record: {row}");
    assert!(ws.vault_sources[0].has_credential);
    assert!(h.hub.way.keys.secret_kept(&v::source_secret_name(&id)));
    let listed = h.list(json!({})).await;
    assert!(!listed.to_string().contains("pill.vault_source."), "a source's key is never listed: {listed}");

    // Upstream has two logins; a pull keeps them.
    let opened = open_source(&h.hub.way.keys, &id).unwrap();
    assert_eq!(opened.credential.as_deref().map(|c| c.as_str()), Some("bw-api-key-0123456789"));
    let mut gh = login("a", "GitHub", "upstream-one");
    gh.totp_uri = Some(format!("otpauth://totp/GitHub:alice?secret={SEED}"));
    adapter.put_upstream(&opened.salt, gh);
    adapter.put_upstream(&opened.salt, login("b", "GitLab", "upstream-two"));
    let synced = h.owner("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.unwrap();
    match synced.output {
        Output::VaultSynced { pulled, changed, error, .. } => assert_eq!((pulled, changed, error), (2, 2, None)),
        other => panic!("{other:?}"),
    }
    let ws = h.workspace().await;
    let status = &ws.vault_sources[0].status;
    assert_eq!(status.item_count, 2);
    assert!(status.last_pull_at.is_some() && status.last_error_code.is_none());
    let row = serde_json::to_string(&ws).unwrap();
    assert!(!row.contains("upstream-one") && !row.contains(SEED), "no value in the record");

    // Listed with provenance, narrowed by domain, query, source and kind.
    let listed = h.list(json!({ "domain": "gist.github.com" })).await;
    let entries = listed["secrets"].as_array().unwrap();
    assert_eq!(entries.len(), 1, "{listed}");
    assert_eq!(entries[0]["name"], json!("bw/github"));
    assert_eq!(entries[0]["source_id"], json!(id));
    assert_eq!(entries[0]["provider"], json!("bitwarden"));
    assert_eq!(entries[0]["sync_state"], json!("synced"));
    assert_eq!(entries[0]["read_only"], json!(false));
    assert!(!listed.to_string().contains("upstream-one"));
    assert_eq!(h.list(json!({ "source_id": id, "limit": 1 })).await["next_cursor"], json!("bw/github"));
    assert_eq!(h.list(json!({ "query": "gitlab" })).await["secrets"].as_array().unwrap().len(), 1);

    // A login's own TOTP key gives its code: to the owner.
    let code = h.owner("secret.totp_code", json!({ "name": "bw/github" })).await.unwrap();
    assert!(matches!(code.output, Output::TotpCode { ref code, .. } if code.len() == 6), "{:?}", code.output);
    // A thread reaching it is refused its code without a grant (a second
    // factor is granted as the login is, VS-1 P1-3), and given it on one.
    let refused = h.send(&agent, "secret.totp_code", json!({ "name": "bw/github" })).await.expect_err("no grant");
    assert!(format!("{refused:?}").contains("approved ask"), "{refused:?}");
    h.owner("secret.set_policy", json!({ "secret": "bw/github", "projects": { project.as_str(): { "mode": "blanket" } } })).await.unwrap();
    let granted = h.send(&agent, "secret.totp_code", json!({ "name": "bw/github" })).await.unwrap();
    assert!(matches!(granted.output, Output::TotpCode { ref code, .. } if code.len() == 6), "{:?}", granted.output);
    h.owner("secret.set_policy", json!({ "secret": "bw/github" })).await.unwrap();

    // A name in a manager's namespace is never kept by hand.
    let refused = h.owner("secret.save", json!({ "name": "bw/new-one", "kind": "password", "value": "{\"password\":\"x\"}" })).await.expect_err("namespace");
    assert!(format!("{refused:?}").contains("namespace"), "{refused:?}");

    // A local change of a synced login is owed, then written back.
    let local = json!({ "username": "alice@example.com", "password": "local-change", "urls": ["https://gitlab.com/login"] }).to_string();
    h.owner("secret.save", json!({ "name": "bw/gitlab", "kind": "password", "value": local, "replace": true })).await.unwrap();
    assert_eq!(h.hub.way.keys.provenance("bw/gitlab").unwrap().sync_state, SyncState::Pending);
    assert_eq!(h.workspace().await.vault_sources[0].status.pending_writebacks, 1);
    let pushed = h.owner("vault.source_sync", json!({ "id": id, "mode": "push" })).await.unwrap();
    assert!(matches!(pushed.output, Output::VaultSynced { pushed: 1, .. }), "{:?}", pushed.output);
    assert_eq!(adapter.vault.lock().unwrap().items["b"].password, "local-change");
    assert_eq!(h.hub.way.keys.provenance("bw/gitlab").unwrap().sync_state, SyncState::Synced);
    assert_eq!(h.workspace().await.vault_sources[0].status.pending_writebacks, 0);

    // Changed on both sides: a conflict, settled by keeping upstream's.
    let local = json!({ "username": "alice@example.com", "password": "local-two", "urls": ["https://gitlab.com/login"] }).to_string();
    h.owner("secret.save", json!({ "name": "bw/gitlab", "kind": "password", "value": local, "replace": true })).await.unwrap();
    adapter.put_upstream(&opened.salt, login("b", "GitLab", "upstream-three"));
    h.owner("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.unwrap();
    assert_eq!(h.hub.way.keys.provenance("bw/gitlab").unwrap().sync_state, SyncState::Conflict);
    assert_eq!(h.workspace().await.vault_sources[0].status.conflict_count, 1);
    // A push leaves a conflict alone: upstream is never written over.
    h.owner("vault.source_sync", json!({ "id": id, "mode": "push" })).await.unwrap();
    assert_eq!(adapter.vault.lock().unwrap().items["b"].password, "upstream-three");
    h.owner("vault.conflict_resolve", json!({ "name": "bw/gitlab", "resolution": "keep_upstream" })).await.unwrap();
    assert!(h.hub.way.keys.try_secret_raw("bw/gitlab").unwrap().unwrap().0.contains("upstream-three"));
    assert_eq!(h.hub.way.keys.provenance("bw/gitlab").unwrap().sync_state, SyncState::Synced);

    // Again, settled by pushing the local one over it.
    let local = json!({ "username": "alice@example.com", "password": "local-wins", "urls": ["https://gitlab.com/login"] }).to_string();
    h.owner("secret.save", json!({ "name": "bw/gitlab", "kind": "password", "value": local, "replace": true })).await.unwrap();
    adapter.put_upstream(&opened.salt, login("b", "GitLab", "upstream-four"));
    h.owner("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.unwrap();
    assert_eq!(h.hub.way.keys.provenance("bw/gitlab").unwrap().sync_state, SyncState::Conflict);
    h.owner("vault.conflict_resolve", json!({ "name": "bw/gitlab", "resolution": "push_local" })).await.unwrap();
    assert_eq!(adapter.vault.lock().unwrap().items["b"].password, "local-wins");
    assert_eq!(h.hub.way.keys.provenance("bw/gitlab").unwrap().sync_state, SyncState::Synced);

    // Deleted upstream: tombstoned, refused at once, hidden from threads.
    adapter.remove_upstream("a");
    let synced = h.owner("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.unwrap();
    assert!(matches!(synced.output, Output::VaultSynced { tombstoned: 1, .. }), "{:?}", synced.output);
    let refused = h.owner("secret.totp_code", json!({ "name": "bw/github" })).await.expect_err("tombstoned");
    assert!(format!("{refused:?}").contains("no TOTP key"), "{refused:?}");
    let seen = h.list_as(&agent, json!({})).await;
    assert!(!seen.to_string().contains("bw/github"), "a thread is never told of a tombstoned item: {seen}");
    assert_eq!(h.list(json!({ "source_id": id })).await["secrets"][0]["sync_state"], json!("tombstoned"));

    // A login fill of a thread with no grant is refused before any machine.
    let refused = h.send(&agent, "secret.login_fill", json!({ "login": "bw/gitlab", "field": "password", "target": "T1" })).await.expect_err("no grant");
    assert!(format!("{refused:?}").contains("approved ask") || format!("{refused:?}").contains("reaches"), "{refused:?}");

    // Disconnected: its items and key go.
    let gone = h.owner("vault.source_delete", json!({ "id": id })).await.unwrap();
    assert!(matches!(gone.output, Output::VaultSourceDeleted { items_dropped: 2, .. }), "{:?}", gone.output);
    assert!(!h.hub.way.keys.secret_kept("bw/gitlab") && !h.hub.way.keys.secret_kept(&v::source_secret_name(&id)));
    assert!(h.workspace().await.vault_sources.is_empty());
}

/// A machine-pool source whose machines are all away: its due pull waits,
/// owed the moment one comes back (`due_when_online`), counted as missed,
/// never run on a cloud sandbox or on the hub.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pool_all_away_owes_its_pull_until_a_machine_comes_back() {
    let h = Hub::start("pool-away").await;
    let node = match h.owner("node.pair", json!({ "name": "the laptop", "public_key": format!("sha256:{}", "ef".repeat(32)) })).await.unwrap().output {
        Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let added = h
        .owner("vault.source_add", json!({ "provider": "keepassxc", "label": "KeePassXC", "locality": "machine_pool", "machine_pool": [node], "schedule": { "every": "6h" }, "credential": "db-pass" }))
        .await
        .unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!() };
    // KeePassXC runs on a machine, never the hub.
    let refused = h.owner("vault.source_add", json!({ "provider": "keepassxc", "label": "On the hub", "locality": "hub" })).await.expect_err("machine only");
    assert!(format!("{refused:?}").contains("machine"), "{refused:?}");
    // Due at once (never pulled): the tick finds every machine away.
    h.hub.way.vault_sync_tick().await;
    let status = h.workspace().await.vault_sources[0].status.clone();
    assert!(status.due_when_online, "{status:?}");
    assert_eq!(status.missed_pulls, 1);
    assert!(status.pull_behind_since.is_some());
    assert_eq!(status.last_error_code.as_deref(), Some("machine_away"));
    // Owed, not missed again, until another slot passes.
    h.hub.way.vault_sync_tick().await;
    assert_eq!(h.workspace().await.vault_sources[0].status.missed_pulls, 1);
    // The owner's own sync says the same, never on another place.
    let synced = h.owner("vault.source_sync", json!({ "id": id })).await.unwrap();
    assert!(matches!(synced.output, Output::VaultSynced { error: Some(ref e), .. } if e == "machine_away"), "{:?}", synced.output);
}


/// VS-1 P2-3: a provider's revision moved with nothing Pill keeps changed
/// is adopted (so the next write-back is checked against it); an item
/// edited here and deleted there is a conflict, never a silent drop; and a
/// complete pull missing most of a large source's items tombstones none
/// unless the owner syncs it himself.
#[test]
fn revisions_are_adopted_edits_meet_deletes_as_conflicts_and_mass_deletes_are_held() {
    let dir = scratch("conflicts");
    let keys = Keys::open(&dir.join("keys.db"), &dir.join("local.key")).unwrap();
    let src = source(SyncDirection::TwoWay);
    let rev = |item: ExternalItem, revision: &str| item.with(|i| i.external_hash = revision.into());
    reconcile(&keys, &src, SALT, &[rev(login("a", "GitHub", "one"), "r1"), login("b", "GitLab", "two")], true, false, 1_000).unwrap();
    let a = keys.synced_name_of("vs_test", "a").unwrap();
    assert_eq!(keys.provenance(&a).unwrap().external_hash.as_deref(), Some("r1"));
    let same = reconcile(&keys, &src, SALT, &[rev(login("a", "GitHub", "one"), "r2"), login("b", "GitLab", "two")], true, false, 2_000).unwrap();
    assert_eq!(same.unchanged, 2);
    assert_eq!(keys.provenance(&a).unwrap().external_hash.as_deref(), Some("r2"), "the new revision is adopted");
    // Edited here, deleted there.
    let b = keys.synced_name_of("vs_test", "b").unwrap();
    let mut pending = keys.provenance(&b).unwrap();
    pending.sync_state = SyncState::Pending;
    keys.set_provenance(&b, &pending).unwrap();
    keys.queue_writeback("vs_test", &b, "upsert", None, 2_500).unwrap();
    let gone = reconcile(&keys, &src, SALT, &[rev(login("a", "GitHub", "one"), "r2")], true, false, 3_000).unwrap();
    assert_eq!((gone.conflicts, gone.tombstoned), (1, 0));
    let prov = keys.provenance(&b).unwrap();
    assert_eq!(prov.sync_state, SyncState::Conflict);
    assert!(prov.external_hash.is_none() && !prov.tombstoned(), "a conflict with an upstream delete, the local edit kept");
    // A large source, nearly all missing at once: held.
    let many: Vec<ExternalItem> = (0..30).map(|n| login(&format!("m{n}"), &format!("Site {n}"), "pw")).collect();
    let mut big = source(SyncDirection::PullOnly);
    big.id = "vs_big".into();
    reconcile(&keys, &big, SALT, &many, true, false, 4_000).unwrap();
    let held = reconcile(&keys, &big, SALT, &many[..2], true, false, 5_000).unwrap();
    assert!(held.guarded && held.tombstoned == 0, "{held:?}");
    assert_eq!(counts(&keys, "vs_big").0, 30);
    let asked = reconcile(&keys, &big, SALT, &many[..2], true, true, 6_000).unwrap();
    assert_eq!((asked.guarded, asked.tombstoned), (false, 28), "the owner's own sync lifts it");
}

/// VS-1 P2-4: a write-back names the fields changed since the last sync
/// alone; with none kept, every one.
#[test]
fn a_writeback_names_only_the_fields_changed() {
    let item = login("a", "GitHub", "one");
    let kept = field_hashes(SALT, &item);
    assert!(changed_fields(SALT, &item, Some(&kept)).is_empty());
    let changed = item.clone().with(|i| i.password = "two".into());
    assert_eq!(changed_fields(SALT, &changed, Some(&kept)).into_iter().collect::<Vec<_>>(), vec![v::ItemField::Password]);
    let reordered = item.clone().with(|i| i.urls = vec!["https://GitHub.com/login".into()]);
    assert!(changed_fields(SALT, &reordered, Some(&kept)).is_empty(), "the same urls normalized are no change");
    assert_eq!(changed_fields(SALT, &item, None).len(), v::ItemField::ALL.len());
    assert!(!kept.contains("one"), "no value in the fingerprints");
}

/// VS-1 P2-1: a v1 login (one `url`, no `urls`) has its origin, and a
/// policy's narrowing keeps out what it does not name.
#[test]
fn a_v1_logins_origin_and_a_policys_narrowing() {
    let v1 = json!({ "username": "me", "url": "https://example.com" });
    assert_eq!(crate::vault::login_origins(Some(&v1), &[]), vec!["https://example.com".to_owned()]);
    let v2 = json!({ "urls": ["https://accounts.example.com/", "http://plain.example.com/", "https://www.example.com/"] });
    assert_eq!(crate::vault::login_origins(Some(&v2), &[]), vec!["https://accounts.example.com".to_owned(), "https://www.example.com".to_owned()], "an http url is never one");
    assert_eq!(crate::vault::login_origins(Some(&v2), &["accounts.example.com".to_owned()]), vec!["https://accounts.example.com".to_owned()]);
    assert!(crate::vault::login_origins(None, &[]).is_empty());
}

/// VS-1 P1-2: a source whose runs fail backs off instead of running every
/// minute, and one failing on what only the owner can mend halts until he
/// changes it or syncs it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_failing_source_backs_off_and_a_refused_credential_halts() {
    let proton = adapters().proton.clone();
    let h = Hub::start("backoff").await;
    let added = h.owner("vault.source_add", json!({ "provider": "proton_pass", "label": "Proton", "locality": "hub", "schedule": { "every": "6h" }, "credential": "pat-0123456789" })).await.unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!() };
    proton.vault.lock().unwrap().fail_with = Some(pill_vault_sync::SyncError::Locked);
    let pulls = || proton.vault.lock().unwrap().pulls;
    let before = pulls();
    // Due at once: one run, which fails and backs off.
    h.hub.way.vault_sync_tick().await;
    let status = h.workspace().await.vault_sources.iter().find(|s| s.id == id).unwrap().status.clone();
    assert_eq!((status.consecutive_failures, status.halted, status.last_error_code.as_deref()), (1, false, Some("provider_locked")), "{status:?}");
    assert!(status.next_pull_at.unwrap() > 1_900_000_000_000, "put off by its backoff");
    assert_eq!(pulls(), before, "the locked manager refused before counting a pull");
    // The next tick does not run it again.
    h.hub.way.vault_sync_tick().await;
    let again = h.workspace().await.vault_sources.iter().find(|s| s.id == id).unwrap().status.clone();
    assert_eq!(again, status, "no run, nothing written, on the next tick");
    // A refused credential halts it.
    proton.vault.lock().unwrap().fail_with = Some(pill_vault_sync::SyncError::BadCredential);
    let synced = h.owner("vault.source_sync", json!({ "id": id })).await.unwrap();
    assert!(matches!(synced.output, Output::VaultSynced { error: Some(ref e), .. } if e == "bad_credential"), "{:?}", synced.output);
    let status = h.workspace().await.vault_sources.iter().find(|s| s.id == id).unwrap().status.clone();
    assert!(status.halted && status.consecutive_failures == 2, "{status:?}");
    // The owner mends it: halt and failures cleared, due again.
    proton.vault.lock().unwrap().fail_with = None;
    h.owner("vault.source_update", json!({ "id": id, "credential": "pat-new-0123456789" })).await.unwrap();
    let status = h.workspace().await.vault_sources.iter().find(|s| s.id == id).unwrap().status.clone();
    assert!(!status.halted && status.consecutive_failures == 0, "{status:?}");
    h.hub.way.vault_sync_tick().await;
    let status = h.workspace().await.vault_sources.iter().find(|s| s.id == id).unwrap().status.clone();
    assert!(status.last_pull_at.is_some() && status.last_error_code.is_none(), "{status:?}");
}


/// VS-1R R2-1: an item edited here and deleted upstream stays a conflict
/// on every later pull, its local edit still owed, never tombstoned.
#[test]
fn an_edit_versus_delete_conflict_stays_one_across_pulls() {
    let dir = scratch("sticky-conflict");
    let keys = Keys::open(&dir.join("keys.db"), &dir.join("local.key")).unwrap();
    let src = source(SyncDirection::TwoWay);
    reconcile(&keys, &src, SALT, &[login("a", "GitHub", "one"), login("b", "GitLab", "two")], true, false, 1_000).unwrap();
    let b = keys.synced_name_of("vs_test", "b").unwrap();
    let mut pending = keys.provenance(&b).unwrap();
    pending.sync_state = SyncState::Pending;
    keys.set_provenance(&b, &pending).unwrap();
    keys.queue_writeback("vs_test", &b, "upsert", None, 1_500).unwrap();
    for at in [2_000, 3_000, 4_000] {
        let done = reconcile(&keys, &src, SALT, &[login("a", "GitHub", "one")], true, false, at).unwrap();
        assert_eq!(done.tombstoned, 0, "pull at {at}");
        let prov = keys.provenance(&b).unwrap();
        assert_eq!(prov.sync_state, SyncState::Conflict, "pull at {at}");
        assert!(prov.external_hash.is_none() && !prov.tombstoned());
        assert!(keys.writeback_of("vs_test", &b).is_some(), "its edit still owed at {at}");
    }
    // An ordinary conflict deleted upstream later stays one too.
    let a = keys.synced_name_of("vs_test", "a").unwrap();
    let mut conflict = keys.provenance(&a).unwrap();
    conflict.sync_state = SyncState::Conflict;
    keys.set_provenance(&a, &conflict).unwrap();
    for at in [5_000, 6_000] {
        reconcile(&keys, &src, SALT, &[], true, false, at).unwrap();
        let prov = keys.provenance(&a).unwrap();
        assert_eq!((prov.sync_state, prov.external_hash.is_none(), prov.tombstoned()), (SyncState::Conflict, true, false), "pull at {at}");
    }
}

/// VS-1R R2-3: backoff runs from the last failure, never from the next
/// slot, and a pool that goes away clears a stale failure count, so the
/// pull owed on its return runs.
#[test]
fn backoff_runs_from_the_failure_and_never_holds_back_a_return() {
    const MIN: Millis = 60 * 1000;
    let now = 1_900_000_000_000;
    let failed = VaultSourceStatus { consecutive_failures: 1, last_error_at: Some(now - 2 * MIN), next_pull_at: Some(now + 6 * 60 * MIN), ..Default::default() };
    assert!(backing_off(&failed, now), "within 5 minutes of its failure");
    let later = VaultSourceStatus { last_error_at: Some(now - 10 * MIN), ..failed.clone() };
    assert!(!backing_off(&later, now), "past its backoff, whatever its next slot");
    let owed = VaultSourceStatus { due_when_online: true, ..later };
    assert!(pull_due(&owed, now), "owed on return once the backoff passed");
    assert!(!pull_due(&VaultSourceStatus { due_when_online: true, ..failed }, now));
    // A write-back that timed out waits that many attempts' backoff.
    let timed = VaultSourceStatus { last_error_code: Some("timed_out".into()), last_error_at: Some(now - MIN), ..Default::default() };
    assert!(!push_due(&timed, &[1], now));
    assert!(push_due(&timed, &[1], now + 5 * MIN));
    assert!(!push_due(&timed, &[2], now + 5 * MIN), "two attempts: 15 minutes");
    assert!(!push_due(&VaultSourceStatus::default(), &[], now), "nothing owed");
    assert!(push_due(&VaultSourceStatus::default(), &[0], now));
}

/// VS-1R R2-3 on a hub: a source that failed, whose pool is away at its
/// slot, is owed its pull with its failures cleared (so it runs the
/// moment a machine is back, not at its next slot).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pool_away_clears_a_stale_backoff_for_its_return() {
    let h = Hub::start("wake-after-failure").await;
    let node = match h.owner("node.pair", json!({ "name": "the laptop", "public_key": format!("sha256:{}", "ab".repeat(32)) })).await.unwrap().output {
        Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let added = h.owner("vault.source_add", json!({ "provider": "keepassxc", "label": "KeePassXC", "locality": "machine_pool", "machine_pool": [node], "schedule": { "every": "6h" } })).await.unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!() };
    let now = h.hub.way.clock.now();
    let failed = VaultSourceStatus { consecutive_failures: 2, last_error_code: Some("provider_locked".into()), last_error_at: Some(now - 60 * 60 * 1000), next_pull_at: Some(now - 1), ..Default::default() };
    h.hub.way.record.hub("seed-status", Command::HubVaultSourceStatus(v::VaultSourceStatusSet { id: id.clone(), status: failed, if_locality: None })).await.unwrap();
    h.hub.way.vault_sync_tick().await;
    let status = h.workspace().await.vault_sources[0].status.clone();
    assert!(status.due_when_online && status.consecutive_failures == 0, "{status:?}");
    assert!(pull_due(&status, now + 1), "owed the moment a machine is back");
}

/// A hub-only manager is never kept on a machine pool, added or moved
/// there; one kept so from before is refused its pull, its write-back and
/// its live fetch before its credential leaves the hub, and can still be
/// changed.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hub_only_manager_never_syncs_on_a_machine() {
    adapters();
    let h = Hub::start("hub-only").await;
    let node = match h.owner("node.pair", json!({ "name": "the laptop", "public_key": format!("sha256:{}", "cd".repeat(32)) })).await.unwrap().output {
        Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let refused = h.owner("vault.source_add", json!({ "provider": "keeper", "label": "Keeper", "locality": "machine_pool", "machine_pool": [node] })).await.expect_err("hub only");
    assert!(format!("{refused:?}").contains("`locality: hub`"), "{refused:?}");
    assert!(h.workspace().await.vault_sources.is_empty());

    let added = h.owner("vault.source_add", json!({ "provider": "keeper", "label": "Keeper", "locality": "hub", "schedule": { "every": "manual" }, "credential": "ksm-0123456789" })).await.unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!() };
    let refused = h.owner("vault.source_update", json!({ "id": id, "locality": "machine_pool", "machine_pool": [node] })).await.expect_err("nor moved there");
    assert!(format!("{refused:?}").contains("`locality: hub`"), "{refused:?}");
    assert_eq!(h.workspace().await.vault_sources[0].locality, SyncLocality::Hub);

    // Kept so from before it was refused: past the hub's own check.
    let moved = v::VaultSourceUpdate { id: id.clone(), locality: Some(SyncLocality::MachinePool), machine_pool: Some(vec![NodeId::parse(&node).unwrap()]), ..Default::default() };
    h.hub.way.apply_now(Envelope::new("kept-before", h.member.clone(), Command::VaultSourceUpdate(moved))).await.unwrap();
    let source = h.workspace().await.vault_sources[0].clone();
    assert_eq!(source.locality, SyncLocality::MachinePool);
    let opened = open_source(&h.hub.way.keys, &id).unwrap();
    // `machine_away` would say it went looking for the machine.
    assert_eq!(h.hub.way.pull_items(&source, &opened).await.err(), Some(NotRun::new("provider_unavailable")));
    let push = Push { op: WritebackOp::Upsert, item: login("k1", "Bank", "local"), base: None, changed: Default::default() };
    assert_eq!(h.hub.way.push_one(&source, &opened, &None, push).await.err(), Some(NotRun::new("provider_unavailable")));
    let prov = crate::keys::synced::Provenance { source_id: id.clone(), external_id: "k1".into(), ..Default::default() };
    assert_eq!(h.hub.way.jit_fetch_item(&source, &prov).await.err(), Some(NotRun::new("provider_unavailable")), "nor a live fetch (VS-1R3 X2)");
    h.owner("vault.source_update", json!({ "id": id, "label": "Work" })).await.expect("still renamed");
    h.owner("vault.source_update", json!({ "id": id, "locality": "hub" })).await.expect("and moved back");
}

/// A hub-only source kept on a machine pool from before that was refused,
/// with an edit owed: halted at its first run for what it is, its machine
/// away or not, its key never opened and no try of the edit spent, so the
/// edit goes once the owner moves it to the hub.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_misplaced_source_halts_and_spends_no_try_of_what_it_owes() {
    adapters();
    let h = Hub::start("misplaced").await;
    let way = &h.hub.way;
    let node = match h.owner("node.pair", json!({ "name": "the laptop", "public_key": format!("sha256:{}", "ac".repeat(32)) })).await.unwrap().output {
        Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let added = h.owner("vault.source_add", json!({ "provider": "keeper", "label": "Keeper", "locality": "hub", "direction": "two_way", "schedule": { "every": "6h" }, "credential": "ksm-0123456789" })).await.unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!() };
    let opened = open_source(&way.keys, &id).unwrap();
    let source = h.workspace().await.vault_sources[0].clone();
    reconcile(&way.keys, &source, &opened.salt, &[login("k1", "Bank", "upstream")], true, false, way.clock.now()).unwrap();
    let name = way.keys.synced_name_of(&id, "k1").unwrap();
    let local = json!({ "username": "alice@example.com", "password": "local", "urls": ["https://bank.com/login"] }).to_string();
    h.owner("secret.save", json!({ "name": name, "kind": "password", "value": local, "replace": true })).await.unwrap();
    // Past the hub's own check, as one kept from before it.
    let moved = v::VaultSourceUpdate { id: id.clone(), locality: Some(SyncLocality::MachinePool), machine_pool: Some(vec![NodeId::parse(&node).unwrap()]), ..Default::default() };
    way.apply_now(Envelope::new("kept-before", h.member.clone(), Command::VaultSourceUpdate(moved))).await.unwrap();
    // Opening it would say `source_key_missing`.
    let sealed = way.keys.try_secret_raw(&v::source_secret_name(&id)).unwrap().unwrap().0;
    assert!(way.keys.drop_secret(&v::source_secret_name(&id)).unwrap());

    for tick in 1..=WRITEBACK_TRIES_MOST + 1 {
        way.vault_sync_tick().await;
        let status = h.workspace().await.vault_sources[0].status.clone();
        assert_eq!((status.halted, status.last_error_code.as_deref(), status.consecutive_failures), (true, Some(LOCALITY_MISMATCH), 1), "tick {tick}: {status:?}");
        assert!(!status.due_when_online && status.missed_pulls == 0, "it waits for no machine: {status:?}");
    }
    let misplaced = h.workspace().await.vault_sources[0].clone();
    for mode in ["push", "both"] {
        let asked = h.owner("vault.source_sync", json!({ "id": id, "mode": mode })).await.unwrap();
        assert!(matches!(asked.output, Output::VaultSynced { error: Some(ref e), .. } if e == LOCALITY_MISMATCH), "{:?}", asked.output);
    }
    let owed = || way.keys.writebacks(&id).iter().map(|queued| (queued.name.clone(), queued.attempts, queued.last_error.clone())).collect::<Vec<_>>();
    assert_eq!(owed(), [(name.clone(), 0, None)], "still owed, no try spent");
    assert_eq!(way.keys.provenance(&name).unwrap().sync_state, SyncState::Pending);

    // Moved to the hub: it runs again, its edit due.
    way.keys.put_secret(&v::source_secret_name(&id), &sealed, way.clock.now()).unwrap();
    h.owner("vault.source_update", json!({ "id": id, "locality": "hub" })).await.unwrap();
    let status = h.workspace().await.vault_sources[0].status.clone();
    assert!(!status.halted && push_due(&status, &[0], way.clock.now()), "{status:?}");
    // A tick that read it before the move does not halt it again.
    let report = way.run_source(&misplaced, v::SyncRunMode::Both, Asked::Owner { allow_mass: false }, None).await;
    assert_eq!(report.error.as_deref(), Some(LOCALITY_MISMATCH));
    assert_eq!(h.workspace().await.vault_sources[0].status, status, "the move stands");
    assert_eq!(owed(), [(name, 0, None)]);

    // Moved back, on another schedule: halted by the source as it is kept
    // now, not by a reading from before (every 6 hours, on the hub).
    let before = h.workspace().await.vault_sources[0].clone();
    let back = v::VaultSourceUpdate { id: id.clone(), locality: Some(SyncLocality::MachinePool), machine_pool: Some(vec![NodeId::parse(&node).unwrap()]), schedule: Some(v::SyncSchedule::Manual), ..Default::default() };
    way.apply_now(Envelope::new("moved-back", h.member.clone(), Command::VaultSourceUpdate(back))).await.unwrap();
    way.note_misplaced(&before).await;
    let status = h.workspace().await.vault_sources[0].status.clone();
    assert_eq!((status.halted, status.last_error_code.as_deref(), status.next_pull_at), (true, Some(LOCALITY_MISMATCH), None), "{status:?}");
}

/// The owner's move landing between the reading a halt is judged on and its
/// write stands: the source is not halted for where it no longer syncs.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_move_landing_as_a_misplaced_source_is_halted_stands() {
    adapters();
    let h = Hub::start("misplaced-race").await;
    let way = &h.hub.way;
    let node = match h.owner("node.pair", json!({ "name": "the laptop", "public_key": format!("sha256:{}", "ad".repeat(32)) })).await.unwrap().output {
        Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let added = h.owner("vault.source_add", json!({ "provider": "keeper", "label": "Keeper", "locality": "hub", "schedule": { "every": "6h" }, "credential": "ksm-0123456789" })).await.unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!() };
    // Past the hub's own check, as one kept from before it.
    let away = v::VaultSourceUpdate { id: id.clone(), locality: Some(SyncLocality::MachinePool), machine_pool: Some(vec![NodeId::parse(&node).unwrap()]), ..Default::default() };
    way.apply_now(Envelope::new("kept-before", h.member.clone(), Command::VaultSourceUpdate(away))).await.unwrap();

    let halt = |kept: &VaultSource, status: &mut VaultSourceStatus| {
        assert!(misplaced(kept.provider, kept.locality));
        failed(status, kept, LOCALITY_MISMATCH, true, way.clock.now());
        true
    };
    way.note_kept(&id, |kept, status| {
        let halted = halt(kept, status);
        let home = v::VaultSourceUpdate { id: id.clone(), locality: Some(SyncLocality::Hub), ..Default::default() };
        let home = Envelope::new("moved-meanwhile", h.member.clone(), Command::VaultSourceUpdate(home));
        tokio::task::block_in_place(|| tokio::runtime::Handle::current().block_on(way.apply_now(home))).unwrap();
        halted
    })
    .await;
    let source = h.workspace().await.vault_sources[0].clone();
    assert_eq!(source.locality, SyncLocality::Hub);
    assert!(!source.status.halted && source.status.last_error_code.is_none(), "{:?}", source.status);

    // With no move meanwhile, the same halt is kept.
    let away = v::VaultSourceUpdate { id: id.clone(), locality: Some(SyncLocality::MachinePool), ..Default::default() };
    way.apply_now(Envelope::new("moved-back", h.member.clone(), Command::VaultSourceUpdate(away))).await.unwrap();
    way.note_kept(&id, halt).await;
    let status = h.workspace().await.vault_sources[0].status.clone();
    assert_eq!((status.halted, status.last_error_code.as_deref()), (true, Some(LOCALITY_MISMATCH)), "{status:?}");
}

/// VS-1R R2-4: a manual source that fails is never retried unattended.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_failing_manual_source_is_never_retried_on_its_own() {
    let keeper = adapters().keeper.clone();
    let h = Hub::start("manual-no-retry").await;
    let added = h.owner("vault.source_add", json!({ "provider": "keeper", "label": "Keeper", "locality": "hub", "schedule": { "every": "manual" }, "credential": "ksm-0123456789" })).await.unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!() };
    keeper.vault.lock().unwrap().fail_with = Some(pill_vault_sync::SyncError::Locked);
    h.owner("vault.source_sync", json!({ "id": id })).await.unwrap();
    let status = h.workspace().await.vault_sources[0].status.clone();
    assert_eq!((status.consecutive_failures, status.next_pull_at), (1, None), "{status:?}");
    assert!(!pull_due(&status, h.hub.way.clock.now() + 365 * 24 * 60 * 60 * 1000), "never due on its own");
    h.hub.way.vault_sync_tick().await;
    assert_eq!(h.workspace().await.vault_sources[0].status, status, "the tick leaves it alone");
}

/// VS-1R R2-2: a write-back that times out is counted and backed off, its
/// error told in the source's status, never resent on the next tick.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_writeback_that_times_out_is_counted_and_backed_off() {
    let dashlane = adapters().dashlane.clone();
    let h = Hub::start("push-timeout").await;
    let added = h.owner("vault.source_add", json!({ "provider": "dashlane", "label": "Dashlane", "locality": "hub", "direction": "two_way", "schedule": { "every": "manual" }, "credential": "dcli-0123456789" })).await.unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!() };
    let opened = open_source(&h.hub.way.keys, &id).unwrap();
    dashlane.put_upstream(&opened.salt, login("d1", "Bank", "upstream"));
    h.owner("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.unwrap();
    let local = json!({ "username": "alice@example.com", "password": "local", "urls": ["https://bank.com/login"] }).to_string();
    h.owner("secret.save", json!({ "name": "dl/bank", "kind": "password", "value": local, "replace": true })).await.unwrap();
    set_hub_adapter_wait_for_tests(300);
    dashlane.vault.lock().unwrap().push_delay = Some(std::time::Duration::from_secs(3));
    let pushed = h.owner("vault.source_sync", json!({ "id": id, "mode": "push" })).await.unwrap();
    assert!(matches!(pushed.output, Output::VaultSynced { error: Some(ref e), .. } if e == "timed_out"), "{:?}", pushed.output);
    let owed = h.hub.way.keys.writebacks(&id);
    assert_eq!((owed.len(), owed[0].attempts, owed[0].last_error.as_deref()), (1, 1, Some("timed_out")));
    let status = h.workspace().await.vault_sources[0].status.clone();
    assert_eq!(status.last_error_code.as_deref(), Some("timed_out"), "{status:?}");
    assert!(!push_due(&status, &[1], h.hub.way.clock.now()), "backed off");
    h.hub.way.vault_sync_tick().await;
    assert_eq!(h.hub.way.keys.writebacks(&id)[0].attempts, 1, "never resent on the next tick");
    dashlane.vault.lock().unwrap().push_delay = None;
    set_hub_adapter_wait_for_tests(0);
}

/// VS-1R: an item kept when its source was disconnected (`keep_items`) is
/// the owner's own: editable by hand again, no longer a synced item.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_item_kept_from_a_disconnected_source_is_editable_again() {
    let onepassword = adapters().onepassword.clone();
    let h = Hub::start("keep-items").await;
    let added = h.owner("vault.source_add", json!({ "provider": "onepassword", "label": "1Password", "locality": "hub", "schedule": { "every": "manual" }, "credential": "ops-0123456789" })).await.unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!() };
    let opened = open_source(&h.hub.way.keys, &id).unwrap();
    onepassword.put_upstream(&opened.salt, login("o1", "Mail", "upstream"));
    h.owner("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.unwrap();
    let name = h.hub.way.keys.synced_name_of(&id, "o1").unwrap();
    // Pull only: refused while synced.
    let refused = h.owner("secret.save", json!({ "name": name, "kind": "password", "value": "{\"password\":\"mine-0123\"}", "replace": true })).await.expect_err("pull only");
    assert!(format!("{refused:?}").contains("pull only"), "{refused:?}");
    h.owner("vault.source_delete", json!({ "id": id, "keep_items": true })).await.unwrap();
    assert!(h.hub.way.keys.provenance(&name).is_none(), "no longer synced");
    h.owner("secret.save", json!({ "name": name, "kind": "password", "value": "{\"password\":\"mine-0123\"}", "replace": true })).await.expect("editable by hand");
    assert!(h.hub.way.keys.try_secret_raw(&name).unwrap().unwrap().0.contains("mine-0123"));
    // A new name in the namespace is still never kept by hand.
    let refused = h.owner("secret.save", json!({ "name": "1p/brand-new", "kind": "password", "value": "{\"password\":\"x-0123\"}" })).await.expect_err("namespace");
    assert!(format!("{refused:?}").contains("namespace"), "{refused:?}");
}


/// VS-1R P2-1: a machine's `timed_out` is the hub's timeout (counted,
/// backed off, told), never a provider's error; and P2-3: the shared
/// runner scrubs exactly what the hub never passes on.
#[test]
fn a_machines_timeout_is_a_timeout_and_the_runner_scrubs_the_master_key() {
    assert_eq!(NotRun::said(Some("timed_out"), None).status_code(), "timed_out");
    assert_eq!(NotRun::said(Some("provider_locked"), None).status_code(), "provider_locked");
    assert_eq!(NotRun::said(None, None).status_code(), "provider_error");
    // VS-1R3 X4: a refusal's fixed detail is what the status tells, and one
    // that cannot change by trying again is told so.
    let refused = NotRun::said(Some("invalid"), Some("op_edit_unsafe_passkeys"));
    assert_eq!((refused.0, refused.status_code().as_str(), refused.permanent()), ("invalid", "op_edit_unsafe_passkeys", true));
    assert!(!NotRun::said(Some("provider_locked"), Some("whatever")).permanent());
    assert_eq!(pill_vault_sync::cli::PILL_SECRET_ENV, crate::keys::kek::SECRET_ENV);
    let runner = pill_vault_sync::cli::SystemCommandRunner::default();
    for name in crate::keys::kek::SECRET_ENV {
        assert!(runner.env_remove.iter().any(|kept| kept == name), "{name}");
    }
}

/// VS-1R P2-4: a login deleted upstream while edited here is kept as a
/// conflict (its value and its owed write-back), but filled and read for
/// no one until the owner settles it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_login_deleted_upstream_while_edited_is_used_by_no_one() {
    let onepassword = adapters().onepassword.clone();
    let h = Hub::start("upstream-deleted-conflict").await;
    let added = h.owner("vault.source_add", json!({ "provider": "onepassword", "label": "1Password", "locality": "hub", "direction": "two_way", "schedule": { "every": "manual" } })).await.unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!() };
    let opened = open_source(&h.hub.way.keys, &id).unwrap();
    let mut bank = login("a1", "Bank", "upstream");
    bank.totp_uri = Some(format!("otpauth://totp/Bank:alice?secret={SEED}"));
    onepassword.put_upstream(&opened.salt, bank);
    h.owner("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.unwrap();
    assert!(h.owner("secret.totp_code", json!({ "name": "1p/bank" })).await.is_ok(), "live: its code is read");
    let local = json!({ "username": "alice@example.com", "password": "local-edit", "urls": ["https://bank.com/login"], "totp_uri": format!("otpauth://totp/Bank:alice?secret={SEED}") }).to_string();
    h.owner("secret.save", json!({ "name": "1p/bank", "kind": "password", "value": local, "replace": true })).await.unwrap();
    onepassword.remove_upstream("a1");
    h.owner("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.unwrap();
    let prov = h.hub.way.keys.provenance("1p/bank").unwrap();
    assert_eq!((prov.sync_state, prov.external_hash.is_none()), (SyncState::Conflict, true));
    let refused = h.owner("secret.totp_code", json!({ "name": "1p/bank" })).await.expect_err("gone upstream");
    assert!(format!("{refused:?}").contains("no TOTP key is kept"), "{refused:?}");
    let refused = h.owner("secret.login_fill", json!({ "login": "1p/bank", "field": "password", "target": "T1", "node": "nod_01ARZ3NDEKTSV4RRFFQ69G5FAV" })).await.expect_err("gone upstream");
    assert!(format!("{refused:?}").contains("no login is kept"), "{refused:?}");
    assert!(h.hub.way.keys.try_secret_raw("1p/bank").unwrap().unwrap().0.contains("local-edit"), "its value kept");
    assert!(h.hub.way.keys.writeback_of(&id, "1p/bank").is_some(), "its edit still owed");
}

/// Review 1 P2-1: a run or a disconnect that holds the vault's key as the
/// password is changed with a new recovery key: what it owes upstream stays
/// owed and goes with the new key, and `keep_items` lets nothing go, rather
/// than keep a live-fetch marker as if it were an item.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_vault_key_changed_under_a_run_drops_nothing_it_owes() {
    use crate::keys::vault_lock::{LockRow, Proof};
    let onepassword = adapters().onepassword.clone();
    let h = Hub::start("rekey-under-run").await;
    let keys = &h.hub.way.keys;
    let added = h.owner("vault.source_add", json!({ "provider": "onepassword", "label": "1Password", "locality": "hub", "direction": "two_way", "schedule": { "every": "manual" } })).await.unwrap();
    let Output::VaultSourceKept { id } = added.output else { panic!() };
    let opened = open_source(keys, &id).unwrap();
    onepassword.put_upstream(&opened.salt, login("r1", "Rekeyed", "upstream"));
    h.owner("vault.source_sync", json!({ "id": id, "mode": "pull" })).await.unwrap();
    let name = keys.synced_name_of(&id, "r1").unwrap();
    let local = json!({ "username": "alice@example.com", "password": "local-edit", "urls": ["https://rekeyed.com/login"] }).to_string();
    h.owner("secret.save", json!({ "name": name, "kind": "password", "value": local, "replace": true })).await.unwrap();
    assert!(keys.writeback_of(&id, &name).is_some(), "the premise: owed");

    // Each run below was given `old` as it began; the lock is another by the
    // time it opens anything.
    let (lock, old, _) = LockRow::make("a vault password", 1).unwrap();
    keys.vault_lock_enable(&lock, &Default::default(), crate::vault_unlock::TypedIn::App).unwrap();
    let was = keys.vault_lock_row().unwrap().unwrap();
    let (next, _) = was.rewrap(&old, "another password", true, 2).unwrap();
    keys.vault_lock_change(&was, &next, &old).unwrap();
    let new = keys.vault_lock_row().unwrap().unwrap().open(&Proof::Password(Zeroizing::new("another password".into()))).unwrap();

    let source = h.hub.way.vault_source(&id).await.unwrap();
    let report = h.hub.way.run_source(&source, v::SyncRunMode::Push, Asked::Owner { allow_mass: false }, Some(&old)).await;
    assert_eq!((report.pushed, report.failed), (0, 0));
    let owed = keys.writeback_of(&id, &name).expect("still owed");
    assert_eq!((owed.attempts, keys.provenance(&name).unwrap().sync_state), (0, SyncState::Pending), "and no try of it spent");

    let delete = || v::VaultSourceDelete { id: id.clone(), keep_items: true, ..serde_json::from_value(json!({ "id": id })).unwrap() };
    let gone = |n: u8| Envelope::new(format!("rekey-delete-{n}"), h.member.clone(), Command::VaultSourceDelete(delete()));
    let refused = h.hub.way.vault_source_delete(gone(1), delete(), Some(&old)).await.expect_err("the vault is locked to it");
    assert_eq!(refused, Rejected::not_allowed(crate::vault_unlock::SETTINGS_LOCKED));
    assert!(keys.provenance(&name).is_some() && keys.writeback_of(&id, &name).is_some(), "nothing let go");

    let report = h.hub.way.run_source(&source, v::SyncRunMode::Push, Asked::Owner { allow_mass: false }, Some(&new)).await;
    assert_eq!((report.pushed, report.failed), (1, 0), "{:?}", report.error);
    assert!(keys.writeback_of(&id, &name).is_none());
    h.hub.way.vault_source_delete(gone(2), delete(), Some(&new)).await.expect("unlocked");
    assert!(keys.provenance(&name).is_none() && keys.secret_for_upkeep(&name, Some(&new)).unwrap().unwrap().contains("local-edit"));
}
