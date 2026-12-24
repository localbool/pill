//! A password manager synced on this machine (VS-1): the hub's
//! [`HubFrame::VaultSyncProbe`], [`HubFrame::VaultSyncPull`] and
//! [`HubFrame::VaultSyncPush`], each run beside the hub line in a task of
//! its own through the providers' adapters
//! ([`pill_vault_sync::ProviderRegistry`]), and answered by its own frame
//! under the order's id.
//!
//! - **Values**: a pull's credential and fingerprint key, and a push's
//!   item, are taken out of the order into buffers wiped when dropped; the
//!   items a pull reads wipe themselves when they go
//!   ([`pill_proto::vault::ExternalItem`]). What is said back on a refusal
//!   is a fixed short code alone ([`pill_vault_sync::SyncError::code`]),
//!   never anything a manager said.
//! - **Never in a sandbox**: a cloud sandbox neither says `vault_sync` nor
//!   runs one it is sent (`not_this_machine`), its order dropped unread.
//! - **Bounded**: each call within [`SYNC_WAIT`].
//!
//! [`HubFrame::VaultSyncProbe`]: pill_proto::wire::HubFrame::VaultSyncProbe
//! [`HubFrame::VaultSyncPull`]: pill_proto::wire::HubFrame::VaultSyncPull
//! [`HubFrame::VaultSyncPush`]: pill_proto::wire::HubFrame::VaultSyncPush

use std::sync::{Arc, OnceLock, RwLock};
use std::time::Duration;

use pill_proto::vault::{SyncLocality, VaultProvider};
use pill_proto::wire::{HubFrame, NodeFrame, VaultSyncBatch, VaultSyncProbe, VaultSyncProbed, VaultSyncPull, VaultSyncPush, VaultSyncPushed};
use pill_vault_sync::{ProbeContext, ProviderRegistry, PullRequest, PushRequest, SourceSecrets};
use zeroize::Zeroizing;

use crate::node::Node;

/// What a sandbox's refusal says.
pub const NOT_HERE: &str = "not_this_machine";
/// What a stopping node's refusal says.
pub const STOPPING: &str = "node_stopping";
/// A fingerprint key that is no hex.
pub const BAD_SALT: &str = "bad_salt";
/// A call that took longer than [`SYNC_WAIT`].
pub const TIMED_OUT: &str = "timed_out";
/// A provider this node does not know (a newer hub's).
pub const UNKNOWN_PROVIDER: &str = "unknown_provider";
/// How long one probe, pull or push may take.
/// Shorter than the hub waits for its answer (210 s), so the hub always
/// hears how it ended.
pub const SYNC_WAIT: Duration = Duration::from_secs(180);

fn slot() -> &'static RwLock<Arc<ProviderRegistry>> {
    static REGISTRY: OnceLock<RwLock<Arc<ProviderRegistry>>> = OnceLock::new();
    REGISTRY.get_or_init(|| RwLock::new(Arc::new(ProviderRegistry::with_defaults())))
}

/// The adapters this node syncs through: every provider's own.
pub fn registry() -> Arc<ProviderRegistry> {
    slot().read().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
}

/// Puts `registry` in place of the providers' own, for a test's stand-in
/// manager ([`pill_vault_sync::memory::MemoryAdapter`]).
#[doc(hidden)]
pub fn set_registry_for_tests(registry: ProviderRegistry) {
    *slot().write().unwrap_or_else(std::sync::PoisonError::into_inner) = Arc::new(registry);
}

/// The frame a sync order is refused with, saying `code` and nothing of
/// the order but its id; none for any other frame. Its values are dropped
/// with it unread.
pub fn refusal(frame: &HubFrame, code: &str) -> Option<NodeFrame> {
    let error = Some(code.to_owned());
    match frame {
        HubFrame::VaultSyncProbe(order) => Some(NodeFrame::VaultSyncProbed(VaultSyncProbed { id: order.id.clone(), ok: false, found: Vec::new(), error })),
        HubFrame::VaultSyncPull(order) => Some(NodeFrame::VaultSyncBatch(VaultSyncBatch { id: order.id.clone(), ok: false, items: Vec::new(), complete: false, supports_writeback: false, truncated: false, error })),
        HubFrame::VaultSyncPush(order) => Some(NodeFrame::VaultSyncPushed(VaultSyncPushed { id: order.id.clone(), ok: false, result: None, error })),
        _ => None,
    }
}

/// Take a sync order off the hub line: refused at once in a sandbox or a
/// stopping node; else run in a task of its own and answered by its frame.
pub fn take(node: &Arc<Node>, frame: HubFrame, sandbox: bool) {
    let refused = if sandbox {
        Some(NOT_HERE)
    } else if node.closing.load(std::sync::atomic::Ordering::Acquire) {
        Some(STOPPING)
    } else {
        None
    };
    if let Some(code) = refused {
        if let Some(answer) = refusal(&frame, code) {
            node.link.send(answer);
        }
        return;
    }
    let node = node.clone();
    tokio::spawn(async move {
        if let Some(answer) = answer(frame, &registry()).await {
            node.link.send(answer);
        }
    });
}

/// The answer to a sync order through `registry`; none for any other
/// frame.
pub async fn answer(frame: HubFrame, registry: &ProviderRegistry) -> Option<NodeFrame> {
    match frame {
        HubFrame::VaultSyncProbe(order) => Some(NodeFrame::VaultSyncProbed(probe(order, registry).await)),
        HubFrame::VaultSyncPull(order) => Some(NodeFrame::VaultSyncBatch(pull(order, registry).await)),
        HubFrame::VaultSyncPush(order) => Some(NodeFrame::VaultSyncPushed(push(order, registry).await)),
        _ => None,
    }
}

/// A source's credential and fingerprint key, taken out of an order's
/// fields (left empty behind) into wiped buffers.
fn secrets_of(salt: &mut String, credential: &mut Option<String>) -> Result<SourceSecrets, &'static str> {
    let salt = Zeroizing::new(std::mem::take(salt));
    let credential = credential.take().map(Zeroizing::new);
    let salt = pill_vault_sync::hash::unhex(&salt).ok_or(BAD_SALT)?;
    Ok(SourceSecrets { salt, credential })
}

fn known(provider: VaultProvider) -> Result<VaultProvider, &'static str> {
    if provider == VaultProvider::Unknown { Err(UNKNOWN_PROVIDER) } else { Ok(provider) }
}

/// Which managers this machine has, and whether each is ready. Where each
/// was found (`node`) is the hub's to say.
pub async fn probe(mut order: VaultSyncProbe, registry: &ProviderRegistry) -> VaultSyncProbed {
    let mut ctx = ProbeContext::here(false, false);
    ctx.settings = std::mem::take(&mut order.settings);
    match tokio::time::timeout(SYNC_WAIT, registry.probe_all(&ctx, order.provider)).await {
        Ok(mut found) => {
            for probe in &mut found {
                probe.node = None;
            }
            VaultSyncProbed { id: order.id, ok: true, found, error: None }
        }
        Err(_) => VaultSyncProbed { id: order.id, ok: false, found: Vec::new(), error: Some(TIMED_OUT.into()) },
    }
}

/// A source's items read from its manager on this machine.
pub async fn pull(mut order: VaultSyncPull, registry: &ProviderRegistry) -> VaultSyncBatch {
    let id = std::mem::take(&mut order.id);
    let refused = |code: &str| VaultSyncBatch { id: id.clone(), ok: false, items: Vec::new(), complete: false, supports_writeback: false, truncated: false, error: Some(code.to_owned()) };
    let secrets = match secrets_of(&mut order.salt, &mut order.credential) {
        Ok(secrets) => secrets,
        Err(code) => return refused(code),
    };
    let provider = match known(order.provider) {
        Ok(provider) => provider,
        Err(code) => return refused(code),
    };
    let supports_writeback = registry.get(provider).is_some_and(|adapter| adapter.capabilities().supports_writeback);
    let req = PullRequest { source_id: std::mem::take(&mut order.source), scope: std::mem::take(&mut order.scope), mode: order.mode, since: order.since, secrets, settings: std::mem::take(&mut order.settings) };
    let done = match tokio::time::timeout(SYNC_WAIT, registry.pull(SyncLocality::MachinePool, provider, &req)).await {
        Ok(Ok(batch)) => Ok(batch),
        Ok(Err(error)) => Err(error.code()),
        Err(_) => Err(TIMED_OUT),
    };
    drop(req);
    match done {
        Ok(batch) => {
            tracing::info!(id = %id, provider = provider.as_str(), items = batch.items.len(), complete = batch.complete, "a password manager was read");
            // Held to its bounds already (`ProviderRegistry::pull`).
            let pill_vault_sync::PullBatch { items, complete, truncated } = batch;
            VaultSyncBatch { id: id.clone(), ok: true, items, complete, supports_writeback, truncated, error: None }
        }
        Err(code) => {
            tracing::info!(id = %id, provider = provider.as_str(), error = code, "a password manager was not read");
            refused(code)
        }
    }
}

/// One item written back to its manager on this machine: applied only on
/// upstream's revision as the order names it, else upstream's item back
/// as a conflict.
pub async fn push(mut order: VaultSyncPush, registry: &ProviderRegistry) -> VaultSyncPushed {
    let id = std::mem::take(&mut order.id);
    let refused = |code: &str| VaultSyncPushed { id: id.clone(), ok: false, result: None, error: Some(code.to_owned()) };
    let secrets = match secrets_of(&mut order.salt, &mut order.credential) {
        Ok(secrets) => secrets,
        Err(code) => return refused(code),
    };
    let provider = match known(order.provider) {
        Ok(provider) => provider,
        Err(code) => return refused(code),
    };
    let req = PushRequest {
        source_id: std::mem::take(&mut order.source),
        op: order.op,
        item: std::mem::take(&mut order.item),
        base_revision: order.base_revision.take(),
        changed: std::mem::take(&mut order.changed).into_iter().filter(|field| *field != pill_proto::vault::ItemField::Unknown).collect(),
        secrets,
        settings: std::mem::take(&mut order.settings),
    };
    let done = match tokio::time::timeout(SYNC_WAIT, registry.push(SyncLocality::MachinePool, provider, &req)).await {
        Ok(Ok(outcome)) => Ok(outcome),
        Ok(Err(error)) => Err(error.code()),
        Err(_) => Err(TIMED_OUT),
    };
    drop(req);
    match done {
        Ok(outcome) => {
            let conflict = matches!(outcome, pill_vault_sync::PushOutcome::Conflict { .. });
            tracing::info!(id = %id, provider = provider.as_str(), conflict, "a write-back reached a password manager");
            VaultSyncPushed { id: id.clone(), ok: true, result: Some(outcome.into()), error: None }
        }
        Err(code) => {
            tracing::info!(id = %id, provider = provider.as_str(), error = code, "a write-back did not reach a password manager");
            refused(code)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::vault::ExternalItem;
    use pill_proto::wire::{PushResult, WritebackOp};
    use pill_vault_sync::memory::MemoryAdapter;

    const PASSWORD: &str = "hunter2-correct-horse";

    /// An item (`ExternalItem` wipes itself when dropped, so it is built
    /// field by field, never by struct update).
    fn item(id: &str, label: &str, password: &str, urls: &[&str]) -> ExternalItem {
        let mut item = ExternalItem::default();
        item.external_id = id.into();
        item.label = label.into();
        item.password = password.into();
        item.urls = urls.iter().map(|url| (*url).to_owned()).collect();
        item
    }

    fn memory() -> (MemoryAdapter, ProviderRegistry) {
        let adapter = MemoryAdapter::new(VaultProvider::KeePassXc);
        let mut registry = ProviderRegistry::with_defaults();
        registry.register(Box::new(adapter.clone()));
        (adapter, registry)
    }

    fn pull_order(salt: &str) -> VaultSyncPull {
        VaultSyncPull { id: "p1".into(), source: "vs_a".into(), provider: VaultProvider::KeePassXc, scope: Default::default(), mode: Default::default(), since: None, salt: salt.into(), credential: Some("db-passphrase".into()), settings: Default::default() }
    }

    #[tokio::test]
    async fn a_probe_answers_every_provider_and_names_no_machine() {
        let probed = probe(VaultSyncProbe { id: "q".into(), provider: None, settings: Default::default() }, &ProviderRegistry::with_defaults()).await;
        assert!(probed.ok && probed.found.len() == 7, "{probed:?}");
        assert!(probed.found.iter().all(|found| found.node.is_none()));
        let one = probe(VaultSyncProbe { id: "q".into(), provider: Some(VaultProvider::Bitwarden), settings: Default::default() }, &ProviderRegistry::with_defaults()).await;
        assert_eq!(one.found.len(), 1);
    }

    #[tokio::test]
    async fn a_pull_and_a_push_go_through_the_adapter_and_a_stale_push_is_a_conflict() {
        let (adapter, registry) = memory();
        adapter.put_upstream(&[0xab, 0xcd], item("e1", "Bank", PASSWORD, &["https://bank.example"]));
        let batch = pull(pull_order("abcd"), &registry).await;
        assert!(batch.ok && batch.complete && batch.supports_writeback, "{batch:?}");
        assert_eq!(batch.items.len(), 1);
        assert!(!format!("{batch:?}").contains(PASSWORD), "never printed");
        let base = batch.items[0].external_hash.clone();
        let push_order = |base: &str, password: &str| VaultSyncPush {
            id: "w1".into(),
            source: "vs_a".into(),
            provider: VaultProvider::KeePassXc,
            op: WritebackOp::Upsert,
            item: item("e1", "Bank", password, &[]),
            base_revision: Some(base.into()),
            changed: vec![pill_proto::vault::ItemField::Password],
            salt: "abcd".into(),
            credential: None,
            settings: Default::default(),
        };
        let pushed = push(push_order(&base, "new-one"), &registry).await;
        assert!(matches!(pushed.result, Some(PushResult::Applied { .. })), "{pushed:?}");
        let stale = push(push_order(&base, "another"), &registry).await;
        match stale.result {
            Some(PushResult::Conflict { upstream }) => assert_eq!(upstream.password, "new-one"),
            other => panic!("{other:?}"),
        }
        assert_eq!(adapter.vault.lock().unwrap().items["e1"].password, "new-one", "never clobbered");
    }

    /// A hub-only manager (`bw`) is never run on this machine, whatever an
    /// order says: refused before its adapter hears of it.
    #[tokio::test]
    async fn an_order_for_a_hub_only_manager_is_refused() {
        let adapter = MemoryAdapter::new(VaultProvider::Bitwarden).runs_only_at(SyncLocality::Hub);
        let mut registry = ProviderRegistry::empty();
        registry.register(Box::new(adapter.clone()));
        let mut order = pull_order("abcd");
        order.provider = VaultProvider::Bitwarden;
        let batch = pull(order, &registry).await;
        assert_eq!((batch.ok, batch.error.as_deref()), (false, Some("provider_unavailable")));
        let order = VaultSyncPush {
            id: "w1".into(),
            source: "vs_a".into(),
            provider: VaultProvider::Bitwarden,
            op: WritebackOp::Upsert,
            item: item("", "Bank", PASSWORD, &[]),
            base_revision: None,
            changed: vec![pill_proto::vault::ItemField::Password],
            salt: "abcd".into(),
            credential: None,
            settings: Default::default(),
        };
        let pushed = push(order, &registry).await;
        assert_eq!((pushed.ok, pushed.error.as_deref()), (false, Some("provider_unavailable")));
        let vault = adapter.vault.lock().unwrap();
        assert_eq!((vault.pulls, vault.pushes), (0, 0), "never asked");
    }

    #[tokio::test]
    async fn refusals_are_fixed_codes_alone() {
        let (adapter, registry) = memory();
        let bad = pull(pull_order("not hex"), &registry).await;
        assert_eq!((bad.ok, bad.error.as_deref()), (false, Some(BAD_SALT)));
        adapter.vault.lock().unwrap().fail_with = Some(pill_vault_sync::SyncError::Provider(PASSWORD.into()));
        let failed = pull(pull_order("ab"), &registry).await;
        assert_eq!(failed.error.as_deref(), Some("provider_error"), "never what the manager said");
        let with = |provider| {
            let mut order = pull_order("ab");
            order.provider = provider;
            order
        };
        // Every default provider has an adapter now, so a provider left
        // unregistered stands in for one still to come.
        let mut sparse = ProviderRegistry::empty();
        sparse.register(Box::new(adapter.clone()));
        let missing = pull(with(VaultProvider::Keeper), &sparse).await;
        assert_eq!(missing.error.as_deref(), Some("not_yet_implemented"));
        let unknown = pull(with(VaultProvider::Unknown), &registry).await;
        assert_eq!(unknown.error.as_deref(), Some(UNKNOWN_PROVIDER));
        for frame in [HubFrame::VaultSyncProbe(VaultSyncProbe { id: "x".into(), provider: None, settings: Default::default() }), HubFrame::VaultSyncPull(pull_order("ab"))] {
            let text = serde_json::to_string(&refusal(&frame, NOT_HERE).unwrap()).unwrap();
            assert!(text.contains(NOT_HERE) && !text.contains("db-passphrase"), "{text}");
        }
    }
}
