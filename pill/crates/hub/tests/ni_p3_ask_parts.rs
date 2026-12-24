//! NI-P3 on the hub: a secret's lease end to end (the owner unlocks the
//! vault in Inbox, says yes, the hub's registry holds the lease and hands
//! its sealed material once to its own thread and host; Revoke and Lock end
//! it), with no secret byte in the record, its events or what the asker is
//! told; and an outward draft approved in Inbox read back from the hub's
//! record as approved, with its outward action.
//!
//! Run with `cargo test -p pill-hub --test ni_p3_ask_parts`.

mod common;

use std::sync::Arc;

use common::*;
use pill_hub::secret_leases::{self, LeaseRefusal, Sealed};
use pill_hub::{Clock, Config, Hub, ManualClock};
use pill_proto::AskState;
use pill_proto::{Actor, Applied, Ask, AskId, MemberId, Output, PartSpec, Rejected, SecretLeaseStatus, ThreadId, VaultLockState};
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;
const SECRET: &str = "cf-lease-material-0123456789abcdef";
const CONTEXT: &str = "The deploy needs the Cloudflare token for a few minutes to purge the cache; approving lends it to this thread alone, declining lends nothing.";

struct Hubbed {
    hub: Hub,
    clock: Arc<ManualClock>,
    owner: MemberId,
    thread: ThreadId,
    _scratch: Scratch,
}

async fn start_hub(name: &str) -> Hubbed {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let config = Config::at(&data);
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let member = Actor::Member { member: owner.clone() };
    hub.way.send(member.clone(), None, "harness.add", json!({ "name": "a-harness", "version": "1" }), vec![]).await.unwrap();
    let made = hub.way.send(member, None, "thread.create", json!({ "title": "Deploy the site", "harness": "a-harness" }), vec![]).await.unwrap();
    let thread = match made.output {
        Output::Created { row, .. } => ThreadId::parse(&row.id).unwrap(),
        other => panic!("{other:?}"),
    };
    Hubbed { hub, clock, owner, thread, _scratch: scratch }
}

impl Hubbed {
    fn member(&self) -> Actor {
        Actor::Member { member: self.owner.clone() }
    }

    fn agent(&self) -> Actor {
        Actor::Thread { thread: self.thread.clone() }
    }

    async fn send(&self, actor: Actor, name: &str, args: Value) -> Result<Applied, Rejected> {
        self.hub.way.send(actor, None, name, args, vec![]).await
    }

    async fn raise(&self, actor: Actor, parts: Value) -> AskId {
        let raised = self.send(actor, "ask.raise", json!({ "thread": self.thread, "title": "Lend the Cloudflare token?", "context": CONTEXT, "blocking": false, "parts": parts })).await.expect("raised");
        match raised.output {
            Output::Raised { ask } => ask.id,
            other => panic!("{other:?}"),
        }
    }

    async fn ask(&self, ask: &AskId) -> Ask {
        let id = ask.clone();
        self.hub.record.read(move |store| store.find::<Ask>(id.as_str())).await.unwrap().unwrap()
    }

    async fn answer(&self, ask: &AskId, value: Value) -> Result<Applied, Rejected> {
        self.send(self.member(), "ask.answer", json!({ "ask": ask, "part": "p1", "value": value, "through": "web" })).await
    }

    async fn lease_of(&self, ask: &AskId) -> (Option<VaultLockState>, Option<String>, Option<SecretLeaseStatus>) {
        match &self.ask(ask).await.parts[0].spec {
            PartSpec::SecretLease { vault_state, lease_id, lease_status, .. } => (*vault_state, lease_id.clone(), *lease_status),
            other => panic!("{other:?}"),
        }
    }

    /// Everything the record keeps of the ask, its events and the asking
    /// thread, as text.
    async fn record_text(&self, ask: &AskId) -> String {
        let row = serde_json::to_string(&self.ask(ask).await).unwrap();
        let id = self.thread.clone();
        let thread = self.hub.record.read(move |store| store.find::<pill_proto::Thread>(id.as_str())).await.unwrap();
        format!("{row}\n{}", serde_json::to_string(&thread).unwrap())
    }
}

fn lease_part() -> Value {
    json!([{ "kind": "secret_lease", "vault_integration": "keeper", "item_name": "Cloudflare API token", "target_host": "api.cloudflare.com", "ttl_secs": 600, "why": "Purge the cache after the deploy", "env": "CLOUDFLARE_API_TOKEN" }])
}

/// Unlocked by the owner alone, a yes lends one lease: held by the hub,
/// handed once, sealed, to its own thread and host; never in the record.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_lease_is_lent_once_to_its_thread_and_never_written() {
    let h = start_hub("ni-p3-lease-lent").await;
    let ask = h.raise(h.agent(), lease_part()).await;
    assert_eq!(h.lease_of(&ask).await.0, Some(VaultLockState::Locked));
    assert!(h.answer(&ask, json!({ "kind": "yes" })).await.is_err(), "locked: no lease");

    // The owner's alone: a thread's unlock is refused.
    let refused = h.send(h.agent(), "integration.secret_lease_unlock", json!({ "ask": ask, "part": "p1" })).await.unwrap_err();
    assert!(matches!(refused, Rejected::MembersOnly { .. } | Rejected::NotAllowed { .. }), "{refused:?}");
    assert!(h.send(h.member(), "integration.secret_lease_unlock", json!({ "ask": ask, "part": "p1", "verified_via": "retina" })).await.is_err());
    assert!(h.send(h.member(), "integration.secret_lease_unlock", json!({ "ask": ask, "part": "p1", "ttl_secs": 5 })).await.is_err());
    let unlocked = h.send(h.member(), "integration.secret_lease_unlock", json!({ "ask": ask, "part": "p1", "verified_via": "face_id" })).await.unwrap();
    let Output::SecretLeaseVaultState { vault_state, vault_unlocked_until, .. } = unlocked.output else { panic!("{:?}", unlocked.output) };
    assert_eq!((vault_state, vault_unlocked_until), (VaultLockState::Unlocked, Some(T0 + 300_000)));
    assert_eq!(h.lease_of(&ask).await.0, Some(VaultLockState::Unlocked));

    h.answer(&ask, json!({ "kind": "yes" })).await.expect("lent");
    let (_, lease, status) = h.lease_of(&ask).await;
    let lease = lease.expect("a lease id");
    assert_eq!(status, Some(SecretLeaseStatus::Active));
    secret_leases::admit_answered(&h.hub.way, &ask).await;
    let registry = h.hub.way.secret_leases();
    assert_eq!(registry.status(&lease), Some(SecretLeaseStatus::Active));
    registry.seal(&lease, Sealed::new(SECRET.as_bytes().to_vec()), T0).unwrap();

    let other = ThreadId::parse("thr_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap();
    assert_eq!(secret_leases::take_for_run(&h.hub.way, &ask, &lease, &other, "api.cloudflare.com").await.unwrap_err(), LeaseRefusal::WrongThread);
    assert_eq!(secret_leases::take_for_run(&h.hub.way, &ask, &lease, &h.thread, "evil.example").await.unwrap_err(), LeaseRefusal::WrongHost);
    let taken = secret_leases::take_for_run(&h.hub.way, &ask, &lease, &h.thread, "api.cloudflare.com").await.unwrap().expect("sealed");
    assert_eq!(taken.expose(), SECRET.as_bytes());
    assert_eq!(format!("{taken:?}"), "[REDACTED]");
    drop(taken);
    assert_eq!(secret_leases::take_for_run(&h.hub.way, &ask, &lease, &h.thread, "api.cloudflare.com").await.unwrap_err(), LeaseRefusal::Used);
    assert_eq!(h.lease_of(&ask).await.2, Some(SecretLeaseStatus::Used));

    // Not a byte of it in the record, its row, the thread or a message.
    let kept = h.record_text(&ask).await;
    assert!(!kept.contains(SECRET), "the lease's material reached the record");
    assert!(kept.contains(&lease), "the lease's id is told");
    let data = h.hub.config.data.clone();
    for entry in walk(&data) {
        if let Ok(bytes) = std::fs::read(&entry) {
            assert!(!bytes.windows(SECRET.len()).any(|w| w == SECRET.as_bytes()), "{} holds the lease's material", entry.display());
        }
    }
}

fn walk(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            out.extend(walk(&path));
        } else {
            out.push(path);
        }
    }
    out
}

/// Revoke ends one lease; Lock ends every lease of the vault and shows
/// every open part on it locked again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn revoke_and_lock_end_leases_and_show_the_vault_locked() {
    let h = start_hub("ni-p3-lease-ended").await;
    let first = h.raise(h.agent(), lease_part()).await;
    h.send(h.member(), "integration.secret_lease_unlock", json!({ "ask": first, "part": "p1" })).await.unwrap();
    h.answer(&first, json!({ "kind": "yes" })).await.unwrap();
    let lease = h.lease_of(&first).await.1.unwrap();
    secret_leases::admit_answered(&h.hub.way, &first).await;
    assert!(h.send(h.agent(), "integration.secret_lease_revoke", json!({ "ask": first, "part": "p1", "lease_id": lease })).await.is_err(), "the owner's alone");
    assert!(h.send(h.member(), "integration.secret_lease_revoke", json!({ "ask": first, "part": "p1", "lease_id": "slse_01ARZ3NDEKTSV4RRFFQ69G5FA9" })).await.is_err());
    let revoked = h.send(h.member(), "integration.secret_lease_revoke", json!({ "ask": first, "part": "p1", "lease_id": lease })).await.unwrap();
    assert!(matches!(revoked.output, Output::SecretLeaseVaultState { lease_status: Some(SecretLeaseStatus::Revoked), .. }), "{:?}", revoked.output);
    assert_eq!(h.lease_of(&first).await.2, Some(SecretLeaseStatus::Revoked));
    assert_eq!(h.hub.way.secret_leases().status(&lease), Some(SecretLeaseStatus::Revoked));
    assert_eq!(secret_leases::take_for_run(&h.hub.way, &first, &lease, &h.thread, "api.cloudflare.com").await.unwrap_err(), LeaseRefusal::Revoked);

    // A second lease lent, a third part open and unlocked: Lock ends both.
    let second = h.raise(h.agent(), lease_part()).await;
    h.send(h.member(), "integration.secret_lease_unlock", json!({ "ask": second, "part": "p1" })).await.unwrap();
    h.answer(&second, json!({ "kind": "yes" })).await.unwrap();
    let lent = h.lease_of(&second).await.1.unwrap();
    secret_leases::admit_answered(&h.hub.way, &second).await;
    let third = h.raise(h.agent(), lease_part()).await;
    h.send(h.member(), "integration.secret_lease_unlock", json!({ "ask": third, "part": "p1" })).await.unwrap();
    assert!(h.send(h.member(), "integration.secret_lease_lock", json!({})).await.is_err(), "names what it locks");
    let locked = h.send(h.member(), "integration.secret_lease_lock", json!({ "ask": third, "part": "p1" })).await.unwrap();
    assert!(matches!(locked.output, Output::SecretLeaseVaultState { vault_state: VaultLockState::Locked, revoked: 1, .. }), "{:?}", locked.output);
    assert_eq!(h.lease_of(&second).await.2, Some(SecretLeaseStatus::Revoked));
    assert_eq!(h.lease_of(&third).await.0, Some(VaultLockState::Locked));
    assert!(h.answer(&third, json!({ "kind": "yes" })).await.is_err(), "locked again");
    assert_eq!(h.hub.way.secret_leases().status(&lent), Some(SecretLeaseStatus::Revoked));
    // A no denies, and nothing is lent.
    h.answer(&third, json!({ "kind": "no" })).await.unwrap();
    assert_eq!(h.lease_of(&third).await.2, Some(SecretLeaseStatus::Denied));
}

/// An outward draft the member edited and approved is read back from the
/// hub's record exactly as approved, with the outward action its yes made.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_approved_outward_draft_is_read_from_the_record_as_approved() {
    let h = start_hub("ni-p3-outward").await;
    let ask = h
        .raise(h.member(), json!([{ "kind": "outward_draft", "to": ["alex@supplier.example"], "subject": "Terms", "body": "Hi Alex,\n\nAccepted.", "integration_id": "gmail", "attachments": [{ "name": "terms.pdf", "deliverable": "del_01ARZ3NDEKTSV4RRFFQ69G5FA1" }] }]))
        .await;
    assert!(pill_hub::outward_draft::approved_from_record(&h.hub.way, &ask, "p1").await.is_err(), "not approved yet");
    h.send(h.member(), "ask.edit", json!({ "ask": ask, "part": "p1", "patch": { "kind": "outward_draft", "subject": "Terms accepted", "remove_attachments": [0] } })).await.unwrap();
    h.answer(&ask, json!({ "kind": "yes" })).await.unwrap();
    let approved = pill_hub::outward_draft::approved_from_record(&h.hub.way, &ask, "p1").await.unwrap();
    assert_eq!((approved.subject.as_str(), approved.attachments.len(), approved.edited_by_member), ("Terms accepted", 0, true));
    assert_eq!(approved.to, vec!["alex@supplier.example".to_owned()]);
    let id = approved.outward_action_id.clone();
    let action = h.hub.record.read(move |store| store.find::<pill_proto::OutwardAction>(id.as_str())).await.unwrap().expect("its action");
    assert_eq!((action.kind.as_str(), action.summary.as_str()), ("email", "Terms accepted"));
    assert!(pill_hub::outward_draft::approved_from_record(&h.hub.way, &ask, "p2").await.is_err());
}

impl Hubbed {
    /// A lease lent on a new ask: its ask and lease id.
    async fn lent(&self) -> (AskId, String) {
        let ask = self.raise(self.agent(), lease_part()).await;
        self.send(self.member(), "integration.secret_lease_unlock", json!({ "ask": ask, "part": "p1", "verified_via": "passkey" })).await.unwrap();
        self.answer(&ask, json!({ "kind": "yes" })).await.unwrap();
        let lease = self.lease_of(&ask).await.1.unwrap();
        (ask, lease)
    }
}

/// A hub started again holds no lease in memory: Lock still ends every
/// lease the record holds active, and a run is refused it after.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn lock_ends_leases_a_restarted_hub_never_held() {
    let h = start_hub("ni-p3-lease-restart").await;
    let (ask, lease) = h.lent().await;
    secret_leases::admit_answered(&h.hub.way, &ask).await;
    h.hub.way.secret_leases().forget_all();
    let locked = h.send(h.member(), "integration.secret_lease_lock", json!({ "ask": ask, "part": "p1" })).await.unwrap();
    let Output::SecretLeaseVaultState { revoked, .. } = locked.output else { panic!("{:?}", locked.output) };
    assert!(revoked >= 1, "{revoked}");
    assert_eq!(h.lease_of(&ask).await.2, Some(SecretLeaseStatus::Revoked));
    assert_eq!(secret_leases::take_for_run(&h.hub.way, &ask, &lease, &h.thread, "api.cloudflare.com").await.unwrap_err(), LeaseRefusal::Revoked);
}

/// A lease whose ask was withdrawn, or named with another ask, is never
/// handed; one past its time is ended by the minute's sweep, on its part.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn withdrawn_mismatched_and_expired_leases_are_never_handed() {
    let h = start_hub("ni-p3-lease-refused").await;
    // Open still (a second part waits), so it may be withdrawn with its
    // lease lent.
    let mut parts = lease_part();
    parts.as_array_mut().unwrap().push(json!({ "id": "p2", "kind": "text", "question": "Anything else?" }));
    let ask = h.raise(h.agent(), parts).await;
    h.send(h.member(), "integration.secret_lease_unlock", json!({ "ask": ask, "part": "p1" })).await.unwrap();
    h.answer(&ask, json!({ "kind": "yes" })).await.unwrap();
    let lease = h.lease_of(&ask).await.1.unwrap();
    secret_leases::admit_answered(&h.hub.way, &ask).await;
    let (other, other_lease) = h.lent().await;
    assert_eq!(secret_leases::take_for_run(&h.hub.way, &other, &lease, &h.thread, "api.cloudflare.com").await.unwrap_err(), LeaseRefusal::Unknown, "another ask's lease");
    h.send(h.agent(), "ask.withdraw", json!({ "ask": ask, "note": "done another way" })).await.unwrap();
    assert_eq!(h.ask(&ask).await.state, AskState::Withdrawn);
    assert_eq!(secret_leases::take_for_run(&h.hub.way, &ask, &lease, &h.thread, "api.cloudflare.com").await.unwrap_err(), LeaseRefusal::Revoked);

    // Past its time: the sweep ends it on its part, held or not.
    h.hub.way.secret_leases().forget_all();
    h.clock.advance(601_000);
    assert!(secret_leases::sweep_expired(&h.hub.way).await >= 1);
    assert_eq!(h.lease_of(&other).await.2, Some(SecretLeaseStatus::Expired));
    assert_eq!(secret_leases::take_for_run(&h.hub.way, &other, &other_lease, &h.thread, "api.cloudflare.com").await.unwrap_err(), LeaseRefusal::Expired);
}

/// An approval (`p1`), then an optional lease (`p2`) asked on its yes: with
/// `p1` answered either way the ask is answered, `p2` still unanswered.
fn then_lease() -> Value {
    let mut lease = lease_part()[0].clone();
    lease["id"] = json!("p2");
    lease["required"] = json!(false);
    lease["when"] = json!({ "equals": { "part": "p1", "value": "yes" } });
    json!([{ "id": "p1", "kind": "approve", "action": "Go ahead", "does": "Starts it", "where": "Here", "undo": "Stop it" }, lease])
}

impl Hubbed {
    async fn unlock(&self, ask: &AskId, part: &str) -> Result<Applied, Rejected> {
        self.send(self.member(), "integration.secret_lease_unlock", json!({ "ask": ask, "part": part, "verified_via": "passkey" })).await
    }

    async fn lock(&self, ask: &AskId, part: &str) {
        self.send(self.member(), "integration.secret_lease_lock", json!({ "ask": ask, "part": part })).await.expect("locked");
    }

    async fn answer_p2(&self, ask: &AskId, value: Value) -> Result<Applied, Rejected> {
        self.send(self.member(), "ask.answer", json!({ "ask": ask, "part": "p2", "value": value, "through": "web" })).await
    }

    /// An ask of [`then_lease`], its `p1` answered so: answered, `p2` not.
    async fn answered(&self, first: &str) -> AskId {
        let ask = self.raise(self.agent(), then_lease()).await;
        self.answer(&ask, json!({ "kind": first })).await.unwrap();
        let row = self.ask(&ask).await;
        assert!(row.state == AskState::Answered && row.parts[1].answer.is_none() && row.part_is_active("p2") == (first == "yes"));
        ask
    }

    /// What `p2`'s vault is shown as, and its lease.
    async fn p2(&self, ask: &AskId) -> (Option<VaultLockState>, Option<String>) {
        match &self.ask(ask).await.parts[1].spec {
            PartSpec::SecretLease { vault_state, lease_id, .. } => (*vault_state, lease_id.clone()),
            other => panic!("{other:?}"),
        }
    }

    fn vault_open(&self) -> bool {
        self.hub.way.secret_leases().vault_unlocked_until(&secret_leases::VaultScope::of("keeper", None), self.clock.now()).is_some()
    }
}

/// The vault is unlocked for a lease an answered ask still asks: its late
/// yes lends, once, as on an open ask. Once answered there is nothing to
/// unlock for.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_answered_asks_waiting_lease_is_unlocked_and_lent() {
    let h = start_hub("ni-p3-lease-late").await;
    let ask = h.answered("yes").await;
    assert!(h.answer_p2(&ask, json!({ "kind": "yes" })).await.is_err(), "locked: no lease");
    let refused = h.send(h.agent(), "integration.secret_lease_unlock", json!({ "ask": ask, "part": "p2" })).await.unwrap_err();
    assert!(matches!(refused, Rejected::MembersOnly { .. } | Rejected::NotAllowed { .. }), "{refused:?}");
    h.unlock(&ask, "p2").await.expect("unlocked");
    assert_eq!(h.p2(&ask).await.0, Some(VaultLockState::Unlocked));
    assert_eq!(h.ask(&ask).await.state, AskState::Answered);

    h.answer_p2(&ask, json!({ "kind": "yes" })).await.expect("lent");
    let lease = h.p2(&ask).await.1.expect("a lease id");
    secret_leases::admit_answered(&h.hub.way, &ask).await;
    h.hub.way.secret_leases().seal(&lease, Sealed::new(SECRET.as_bytes().to_vec()), T0).unwrap();
    let taken = secret_leases::take_for_run(&h.hub.way, &ask, &lease, &h.thread, "api.cloudflare.com").await.unwrap().expect("sealed");
    assert_eq!(taken.expose(), SECRET.as_bytes());

    h.lock(&ask, "p2").await;
    assert!(matches!(h.unlock(&ask, "p2").await.unwrap_err(), Rejected::Invalid { .. }), "answered already");
    assert!(!h.vault_open(), "a refused unlock opens nothing");
}

/// No vault is unlocked for a lease its answered ask does not ask, nor for
/// one of a withdrawn ask.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_lease_not_asked_or_withdrawn_unlocks_nothing() {
    let h = start_hub("ni-p3-lease-unasked").await;
    let unasked = h.answered("no").await;
    let withdrawn = h.raise(h.agent(), then_lease()).await;
    h.send(h.agent(), "ask.withdraw", json!({ "ask": withdrawn, "note": "done another way" })).await.unwrap();
    for ask in [&unasked, &withdrawn] {
        let refused = h.unlock(ask, "p2").await.unwrap_err();
        assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
        assert_eq!(h.p2(ask).await.0, Some(VaultLockState::Locked));
        assert!(!h.vault_open(), "a refused unlock opens nothing");
    }
}

/// One unlock shows on every lease part that waits for that vault, on an
/// answered ask too, and on none its answered or withdrawn ask does not
/// ask; Lock takes it back from each.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_unlock_and_a_lock_reach_answered_asks_waiting_leases() {
    let h = start_hub("ni-p3-lease-fan-out").await;
    let waiting = h.answered("yes").await;
    let unasked = h.answered("no").await;
    let withdrawn = h.raise(h.agent(), then_lease()).await;
    h.send(h.agent(), "ask.withdraw", json!({ "ask": withdrawn, "note": "done another way" })).await.unwrap();
    let open = h.raise(h.agent(), lease_part()).await;

    h.unlock(&open, "p1").await.unwrap();
    assert_eq!(h.p2(&waiting).await.0, Some(VaultLockState::Unlocked));
    assert_eq!(h.p2(&unasked).await.0, Some(VaultLockState::Locked));
    assert_eq!(h.p2(&withdrawn).await.0, Some(VaultLockState::Locked));

    h.lock(&open, "p1").await;
    assert_eq!(h.p2(&waiting).await.0, Some(VaultLockState::Locked));
    assert!(h.answer_p2(&waiting, json!({ "kind": "yes" })).await.is_err(), "locked again: no lease");

    // And from the answered ask to the open one.
    h.unlock(&waiting, "p2").await.unwrap();
    assert_eq!(h.lease_of(&open).await.0, Some(VaultLockState::Unlocked));
}

/// A lease unlocked while its ask was open, then not asked, is locked with
/// the rest: asked again within the unlock's time, its yes lends nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_lease_asked_again_never_lends_from_an_unlock_taken_back() {
    let h = start_hub("ni-p3-lease-asked-again").await;
    let ask = h.raise(h.agent(), then_lease()).await;
    // On an open ask it is unlocked ahead of the step that asks it.
    h.unlock(&ask, "p2").await.expect("unlocked");
    h.answer(&ask, json!({ "kind": "no" })).await.unwrap();
    assert_eq!((h.ask(&ask).await.state, h.p2(&ask).await.0), (AskState::Answered, Some(VaultLockState::Unlocked)));
    h.lock(&ask, "p2").await;
    assert_eq!(h.p2(&ask).await.0, Some(VaultLockState::Locked));
    h.send(h.member(), "ask.take_back", json!({ "ask": ask, "part": "p1" })).await.unwrap();
    h.answer(&ask, json!({ "kind": "yes" })).await.unwrap();
    assert!(h.answer_p2(&ask, json!({ "kind": "yes" })).await.is_err(), "locked: no lease");
}

/// A lease unlocked, then declined, is locked with the rest: its no taken
/// back within the unlock's time, its yes lends nothing until the vault is
/// unlocked afresh.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_no_taken_back_never_lends_from_an_unlock_taken_back() {
    let h = start_hub("ni-p3-lease-no-taken-back").await;
    let ask = h.raise(h.agent(), lease_part()).await;
    h.unlock(&ask, "p1").await.expect("unlocked");
    h.answer(&ask, json!({ "kind": "no" })).await.unwrap();
    assert_eq!(h.lease_of(&ask).await, (Some(VaultLockState::Unlocked), None, Some(SecretLeaseStatus::Denied)));
    h.lock(&ask, "p1").await;
    assert_eq!(h.lease_of(&ask).await, (Some(VaultLockState::Locked), None, Some(SecretLeaseStatus::Denied)));

    h.send(h.member(), "ask.take_back", json!({ "ask": ask, "part": "p1" })).await.unwrap();
    let refused = h.answer(&ask, json!({ "kind": "yes" })).await.unwrap_err();
    assert!(matches!(refused, Rejected::Conflict { .. }), "locked: no lease: {refused:?}");
    assert_eq!(h.lease_of(&ask).await, (Some(VaultLockState::Locked), None, Some(SecretLeaseStatus::Pending)));

    h.unlock(&ask, "p1").await.expect("unlocked afresh");
    h.answer(&ask, json!({ "kind": "yes" })).await.expect("lent");
    let (_, lease, status) = h.lease_of(&ask).await;
    assert!(lease.is_some() && status == Some(SecretLeaseStatus::Active), "{lease:?} {status:?}");
}
