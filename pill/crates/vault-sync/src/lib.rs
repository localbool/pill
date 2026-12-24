//! Password manager sync (VS-1): what every manager's adapter implements
//! ([`VaultSyncAdapter`]), the registry the hub and the node dispatch
//! through ([`ProviderRegistry`]), and the pure pieces both sides share:
//! an item's keyed fingerprint ([`item_hash`]), URLs and domains
//! normalized ([`domain`]), and the namespaced vault names synced items are
//! kept under ([`vault_key`]), never colliding with a name kept by hand.
//!
//! Each of the seven managers has a file of its own under
//! [`providers`]: its adapter, written and tested apart from the others.
//!
//! Nothing here keeps a value: an [`ExternalItem`] wipes its secret fields
//! when it goes, and `Debug` prints none of them.
//!
//! # The contract every adapter keeps
//!
//! - **Credentials**: a source's credential reaches the adapter as one
//!   string ([`SourceSecrets::credential`]). A provider that needs several
//!   values (a client id and secret, a master password and a key file's
//!   passphrase) takes them as one JSON object
//!   (`{"client_id": "...", "client_secret": "..."}`). A credential is
//!   handed to a CLI on its standard input or in its environment, never on
//!   its argument list, and never logged.
//! - **Settings**: everything else a provider needs that is no secret (a
//!   vault server's address, a region, an account, a database file's path)
//!   comes as `settings` (`pill_proto::vault::check_settings`), the
//!   machine's own over the source's.
//! - **Pull**: every item in scope, normalized. An adapter that can read
//!   only what changed since `since` says `complete: false`, so nothing
//!   missing is taken as deleted.
//! - **Push is a patch**: it writes only the fields named in
//!   [`PushRequest::changed`], read from the request's item, leaving every
//!   other field upstream, and everything upstream keeps that Pill does not
//!   (custom fields, passkeys, attachments, tags, urls Pill could not read),
//!   as it is. It applies only while upstream's revision is still
//!   `base_revision`; else it answers [`PushOutcome::Conflict`] with
//!   upstream's item, never writing over it. An item with an empty
//!   `external_id` is created whole.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use async_trait::async_trait;
use zeroize::Zeroizing;

pub mod cli;
pub mod domain;
pub mod hash;
pub mod keys;
pub mod memory;
pub mod providers;

pub use domain::{extract_etld_plus_one, host_of, normalize_url, origin_allowed, origin_of};
pub use hash::{item_hash, item_hash_hex_salt};
pub use keys::{slug, vault_key};
pub use pill_proto::vault::{
    ExternalItem, ProbeState, ProviderProbe, SyncLocality, SyncMode, VaultProvider, VaultSourceScope,
};
pub use pill_proto::wire::WritebackOp;

/// What a manager can do, as its adapter says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProviderCapabilities {
    /// Writes an item back (two-way sync).
    pub supports_writeback: bool,
    /// Fetches one item's values when used (`jit_metadata`).
    pub supports_jit: bool,
    /// Runs on the hub with a sealed credential, 24/7.
    pub supports_hub_cloud: bool,
    /// Runs on an owner's machine (a desktop app, a local file).
    pub supports_machine_local: bool,
    /// Where a new source of it syncs unless the owner says.
    pub default_locality: SyncLocality,
}

impl ProviderCapabilities {
    /// Whether it runs where a source of `locality` syncs: on the hub, or
    /// on an owner's machine.
    pub fn runs_at(&self, locality: SyncLocality) -> bool {
        match locality {
            SyncLocality::Hub => self.supports_hub_cloud,
            SyncLocality::MachinePool => self.supports_machine_local,
        }
    }
}

/// Where a probe runs.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProbeContext {
    /// On the hub itself (cloud credentials), not a machine.
    pub on_hub: bool,
    /// In a cloud sandbox: every machine-local manager is unavailable.
    pub in_sandbox: bool,
    /// `std::env::consts::OS` of where it runs.
    pub os: String,
    /// Non-secret settings to probe with (a source's, on this machine).
    pub settings: BTreeMap<String, String>,
}

impl ProbeContext {
    /// Here, as this process sees it.
    pub fn here(on_hub: bool, in_sandbox: bool) -> ProbeContext {
        ProbeContext { on_hub, in_sandbox, os: std::env::consts::OS.to_owned(), settings: BTreeMap::new() }
    }
}

/// What a probe found: [`ProviderProbe`].
pub type ProbeResult = ProviderProbe;

/// A source's credential and fingerprint key, for one call alone: wiped
/// when it goes, never printed.
#[derive(Clone, Default)]
pub struct SourceSecrets {
    /// The source's fingerprint key: an item's revision where the
    /// manager keeps none ([`item_hash`]).
    pub salt: Zeroizing<Vec<u8>>,
    /// The provider's credential (a token, a database's password).
    pub credential: Option<Zeroizing<String>>,
}

impl fmt::Debug for SourceSecrets {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SourceSecrets").field("salt", &"..").field("credential", &self.credential.as_ref().map(|_| "..")).finish()
    }
}

/// Read a source's items.
#[derive(Clone, Debug, Default)]
pub struct PullRequest {
    pub source_id: String,
    pub scope: VaultSourceScope,
    pub mode: SyncMode,
    /// Only items changed since, where the manager can tell (an adapter
    /// that cannot returns every item, `complete`).
    pub since: Option<pill_proto::Millis>,
    pub secrets: SourceSecrets,
    /// Non-secret settings, the machine's own over the source's.
    pub settings: BTreeMap<String, String>,
}

/// What a pull read: each item wiped when it goes.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct PullBatch {
    pub items: Vec<ExternalItem>,
    /// Every item in scope (so one missing was deleted upstream), not
    /// only those changed since.
    pub complete: bool,
    /// Items were left out to keep it within [`PULL_BYTES_MOST`] (never
    /// `complete` then).
    pub truncated: bool,
}

/// Write one item back.
#[derive(Clone, Debug)]
pub struct PushRequest {
    pub source_id: String,
    pub op: WritebackOp,
    /// For an update or a delete, its `external_id` names the upstream
    /// item; empty for a new one.
    pub item: ExternalItem,
    /// The revision upstream had at the last sync: the write applies only
    /// while upstream still has it.
    pub base_revision: Option<String>,
    /// The fields changed here: the write patches these alone. Every field
    /// for a new item (empty `external_id`).
    pub changed: BTreeSet<pill_proto::vault::ItemField>,
    pub secrets: SourceSecrets,
    /// Non-secret settings, the machine's own over the source's.
    pub settings: BTreeMap<String, String>,
}

/// How a write-back went: applied, or upstream changed since (its item
/// comes back, never written over).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PushOutcome {
    Applied { external_id: String, new_hash: String, updated_at: Option<pill_proto::Millis> },
    Conflict { upstream: ExternalItem },
}

impl From<PushOutcome> for pill_proto::wire::PushResult {
    fn from(outcome: PushOutcome) -> pill_proto::wire::PushResult {
        match outcome {
            PushOutcome::Applied { external_id, new_hash, updated_at } => pill_proto::wire::PushResult::Applied { external_id, new_hash, updated_at },
            PushOutcome::Conflict { upstream } => pill_proto::wire::PushResult::Conflict { upstream },
        }
    }
}

impl From<pill_proto::wire::PushResult> for PushOutcome {
    fn from(result: pill_proto::wire::PushResult) -> PushOutcome {
        match result {
            pill_proto::wire::PushResult::Applied { external_id, new_hash, updated_at } => PushOutcome::Applied { external_id, new_hash, updated_at },
            pill_proto::wire::PushResult::Conflict { upstream } => PushOutcome::Conflict { upstream },
        }
    }
}

/// Fetch one item's values when used (`jit_metadata`).
#[derive(Clone, Debug)]
pub struct JitFetchRequest {
    pub source_id: String,
    pub external_id: String,
    pub secrets: SourceSecrets,
    /// Non-secret settings, the source's.
    pub settings: BTreeMap<String, String>,
}

/// Why a sync call failed: a fixed short code ([`SyncError::code`]) and a
/// line with no value in it.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum SyncError {
    #[error("this password manager is not supported yet")]
    NotYetImplemented,
    #[error("this password manager cannot run here: {0}")]
    Unavailable(String),
    #[error("the password manager is locked or signed out")]
    Locked,
    #[error("the operating system has not granted what the password manager needs")]
    NeedsPermission,
    #[error("the password manager refused the credential")]
    BadCredential,
    #[error("no such item upstream")]
    NotFound,
    #[error("the password manager does not write back")]
    ReadOnly,
    #[error("refused: {0}")]
    Invalid(String),
    /// It did not finish in time (a CLI waiting on a person, a hung call).
    #[error("the password manager did not answer in time")]
    TimedOut,
    #[error("the password manager failed: {0}")]
    Provider(String),
}

impl SyncError {
    /// A fixed code for a status token (`provider_locked`).
    pub fn code(&self) -> &'static str {
        match self {
            SyncError::NotYetImplemented => "not_yet_implemented",
            SyncError::Unavailable(_) => "provider_unavailable",
            SyncError::Locked => "provider_locked",
            SyncError::NeedsPermission => "needs_permission",
            SyncError::BadCredential => "bad_credential",
            SyncError::NotFound => "not_found",
            SyncError::ReadOnly => "read_only",
            SyncError::Invalid(_) => "invalid",
            SyncError::TimedOut => "timed_out",
            SyncError::Provider(_) => "provider_error",
        }
    }

    /// A code read back from the wire (a node's answer): its fixed error.
    pub fn from_code(code: &str) -> SyncError {
        match code {
            "not_yet_implemented" => SyncError::NotYetImplemented,
            "provider_unavailable" => SyncError::Unavailable(String::new()),
            "provider_locked" => SyncError::Locked,
            "needs_permission" => SyncError::NeedsPermission,
            "bad_credential" => SyncError::BadCredential,
            "not_found" => SyncError::NotFound,
            "read_only" => SyncError::ReadOnly,
            "invalid" => SyncError::Invalid(String::new()),
            "timed_out" => SyncError::TimedOut,
            other => SyncError::Provider(other.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(40).collect()),
        }
    }
}

/// One password manager's adapter: probe, pull, push and (optionally) a
/// live fetch. Every value it handles is wiped when it goes; a refusal
/// never carries one.
#[async_trait]
pub trait VaultSyncAdapter: Send + Sync {
    fn provider(&self) -> VaultProvider;

    fn capabilities(&self) -> ProviderCapabilities;

    /// Whether the manager is installed, unlocked and permitted here: for
    /// the owner's guided setup.
    async fn probe(&self, ctx: &ProbeContext) -> ProbeResult;

    /// Read the source's items, normalized.
    async fn pull(&self, req: &PullRequest) -> Result<PullBatch, SyncError>;

    /// Write one item back, only while upstream's revision is still the
    /// request's `base_revision`; never silently over a newer one.
    async fn push(&self, req: &PushRequest) -> Result<PushOutcome, SyncError>;

    /// One item's values, fetched when used; by default not supported.
    async fn jit_fetch(&self, _req: &JitFetchRequest) -> Result<Zeroizing<ExternalItem>, SyncError> {
        Err(SyncError::NotYetImplemented)
    }
}

/// The adapters by provider: every one of the seven, registered at start
/// ([`ProviderRegistry::with_defaults`]); one registered again replaces it.
pub struct ProviderRegistry {
    adapters: BTreeMap<VaultProvider, Box<dyn VaultSyncAdapter>>,
}

impl Default for ProviderRegistry {
    fn default() -> ProviderRegistry {
        ProviderRegistry::with_defaults()
    }
}

impl fmt::Debug for ProviderRegistry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProviderRegistry").field("providers", &self.adapters.keys().collect::<Vec<_>>()).finish()
    }
}

impl ProviderRegistry {
    /// None registered.
    pub fn empty() -> ProviderRegistry {
        ProviderRegistry { adapters: BTreeMap::new() }
    }

    /// Every provider's own adapter ([`providers::all`]).
    pub fn with_defaults() -> ProviderRegistry {
        let mut registry = ProviderRegistry::empty();
        for adapter in providers::all() {
            registry.register(adapter);
        }
        registry
    }

    /// Registers `adapter` for its provider, replacing the one there.
    pub fn register(&mut self, adapter: Box<dyn VaultSyncAdapter>) {
        self.adapters.insert(adapter.provider(), adapter);
    }

    pub fn get(&self, provider: VaultProvider) -> Option<&dyn VaultSyncAdapter> {
        self.adapters.get(&provider).map(|adapter| adapter.as_ref())
    }

    pub fn providers(&self) -> Vec<VaultProvider> {
        self.adapters.keys().copied().collect()
    }

    fn adapter(&self, provider: VaultProvider) -> Result<&dyn VaultSyncAdapter, SyncError> {
        self.get(provider).ok_or(SyncError::NotYetImplemented)
    }

    /// The provider's adapter, if it runs `on` this side: a hub-only
    /// manager's CLI is never started on a machine, nor a machine's own on
    /// the hub, whatever a source or an order says.
    fn adapter_on(&self, provider: VaultProvider, on: SyncLocality) -> Result<&dyn VaultSyncAdapter, SyncError> {
        let adapter = self.adapter(provider)?;
        if !adapter.capabilities().runs_at(on) {
            return Err(SyncError::Unavailable(match on {
                SyncLocality::Hub => "it syncs on the owner's machines, not on the hub".into(),
                SyncLocality::MachinePool => "it syncs on the hub, not on a machine".into(),
            }));
        }
        Ok(adapter)
    }

    /// Every registered provider (or one) probed here, in order. In a
    /// sandbox, a machine-local manager is told unavailable without being
    /// asked.
    pub async fn probe_all(&self, ctx: &ProbeContext, only: Option<VaultProvider>) -> Vec<ProbeResult> {
        let mut found = Vec::new();
        for (provider, adapter) in &self.adapters {
            if only.is_some_and(|only| only != *provider) {
                continue;
            }
            let caps = adapter.capabilities();
            let runs_here = if ctx.on_hub { caps.supports_hub_cloud } else { caps.supports_machine_local && !ctx.in_sandbox };
            if !runs_here {
                found.push(ProviderProbe { provider: *provider, state: ProbeState::Unavailable, detail: None, supports_writeback: caps.supports_writeback, node: None });
                continue;
            }
            found.push(adapter.probe(ctx).await);
        }
        found
    }

    /// A pull through the provider's adapter `on` the side this runs on
    /// (refused where the provider does not run), bounded: only items with a
    /// password or a TOTP key (nothing else is kept), each field held to its
    /// most ([`bounded`]), and the batch to [`PULL_ITEMS_MOST`] items and
    /// [`PULL_BYTES_MOST`] bytes, the rest left out (`truncated`, never
    /// `complete`).
    pub async fn pull(&self, on: SyncLocality, provider: VaultProvider, req: &PullRequest) -> Result<PullBatch, SyncError> {
        let batch = self.adapter_on(provider, on)?.pull(req).await?;
        Ok(bounded(batch))
    }

    /// A write-back through the provider's adapter `on` the side this runs
    /// on, refused as [`ProviderRegistry::pull`] is.
    pub async fn push(&self, on: SyncLocality, provider: VaultProvider, req: &PushRequest) -> Result<PushOutcome, SyncError> {
        let adapter = self.adapter_on(provider, on)?;
        if !adapter.capabilities().supports_writeback {
            return Err(SyncError::ReadOnly);
        }
        adapter.push(req).await
    }

    /// A live fetch through the provider's adapter `on` the side this runs
    /// on, refused as [`ProviderRegistry::pull`] is.
    pub async fn jit_fetch(&self, on: SyncLocality, provider: VaultProvider, req: &JitFetchRequest) -> Result<Zeroizing<ExternalItem>, SyncError> {
        let adapter = self.adapter_on(provider, on)?;
        if !adapter.capabilities().supports_jit {
            return Err(SyncError::NotYetImplemented);
        }
        adapter.jit_fetch(req).await
    }
}

/// The most items one pull carries.
pub const PULL_ITEMS_MOST: usize = pill_proto::vault::VAULT_PULL_ITEMS_MOST;
/// The most bytes of fields one pull carries: well within a line's frame.
pub const PULL_BYTES_MOST: usize = 6 * 1024 * 1024;
/// Each field's most, in bytes (a longer note is cut at a character).
pub const LABEL_BYTES_MOST: usize = 512;
pub const USERNAME_BYTES_MOST: usize = 1024;
pub const PASSWORD_BYTES_MOST: usize = 8 * 1024;
pub const URL_BYTES_MOST: usize = 2048;
pub const URLS_MOST: usize = 32;
pub const TOTP_BYTES_MOST: usize = 2048;
pub const NOTES_BYTES_MOST: usize = 16 * 1024;

fn cut(text: &mut String, most: usize) {
    if text.len() > most {
        let mut at = most;
        while !text.is_char_boundary(at) {
            at -= 1;
        }
        // The whole old buffer is wiped, not only its tail.
        let mut old = std::mem::take(text);
        *text = old[..at].to_owned();
        zeroize::Zeroize::zeroize(&mut old);
    }
}

/// An item's size as carried: its fields' bytes.
pub fn item_bytes(item: &ExternalItem) -> usize {
    item.external_id.len() + item.label.len() + item.username.len() + item.password.len() + item.urls.iter().map(String::len).sum::<usize>() + item.totp_uri.as_ref().map_or(0, String::len) + item.notes.as_ref().map_or(0, String::len) + item.external_hash.len() + item.vault.as_ref().map_or(0, String::len) + 64
}

/// An item's size as it goes on the wire: its JSON's bytes, escapes and
/// all (a control character in a note is six bytes there). The JSON is
/// wiped once measured.
pub fn item_wire_bytes(item: &ExternalItem) -> usize {
    match serde_json::to_vec(item) {
        Ok(json) => Zeroizing::new(json).len(),
        Err(_) => usize::MAX,
    }
}

/// A batch held to its bounds: items with neither a password nor a TOTP
/// key dropped; each field cut or refused past its most (an item whose
/// password or TOTP key is too long to be one is dropped, an over-long url
/// left out, a long note cut); at most [`PULL_ITEMS_MOST`] items and
/// [`PULL_BYTES_MOST`] bytes, the rest left out and the batch marked
/// `truncated` and never `complete`.
pub fn bounded(mut batch: PullBatch) -> PullBatch {
    let items = std::mem::take(&mut batch.items);
    let mut kept = Vec::with_capacity(items.len().min(PULL_ITEMS_MOST));
    let mut bytes = 0usize;
    for mut item in items {
        let has_totp = item.totp_uri.as_deref().is_some_and(|uri| !uri.trim().is_empty());
        if item.password.is_empty() && !has_totp {
            continue;
        }
        if item.password.len() > PASSWORD_BYTES_MOST || item.totp_uri.as_ref().is_some_and(|uri| uri.len() > TOTP_BYTES_MOST) || item.external_id.len() > LABEL_BYTES_MOST {
            continue;
        }
        cut(&mut item.label, LABEL_BYTES_MOST);
        cut(&mut item.username, USERNAME_BYTES_MOST);
        item.urls.retain(|url| url.len() <= URL_BYTES_MOST);
        item.urls.truncate(URLS_MOST);
        if let Some(notes) = item.notes.as_mut() {
            cut(notes, NOTES_BYTES_MOST);
        }
        // Counted as it goes on the wire, so no escaping takes a batch past
        // a line's frame (VS-1R).
        let size = item_wire_bytes(&item);
        if kept.len() >= PULL_ITEMS_MOST || bytes.saturating_add(size) > PULL_BYTES_MOST {
            batch.truncated = true;
            batch.complete = false;
            break;
        }
        bytes += size;
        kept.push(item);
    }
    batch.items = kept;
    batch
}

/// Whether `item` is taken by `scope`: its vault among the named ones (or
/// none named), and its urls' hosts as the scope's domains allow.
pub fn scope_takes(scope: &VaultSourceScope, item: &ExternalItem) -> bool {
    if !scope.vaults.is_empty() && !item.vault.as_deref().is_some_and(|vault| scope.vaults.iter().any(|v| v.eq_ignore_ascii_case(vault.trim()))) {
        return false;
    }
    let hosts: Vec<String> = item.urls.iter().filter_map(|url| host_of(url)).collect();
    scope.takes_hosts(hosts.iter().map(String::as_str))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn every_provider_is_registered_and_a_refused_pull_has_a_code() {
        let registry = ProviderRegistry::with_defaults();
        assert_eq!(registry.providers(), VaultProvider::ALL.to_vec());
        let req = PullRequest { source_id: "vs_a".into(), ..Default::default() };
        for provider in VaultProvider::ALL {
            let adapter = registry.get(provider).expect("registered");
            assert_eq!(adapter.provider(), provider);
            let caps = adapter.capabilities();
            assert!(caps.supports_hub_cloud || caps.supports_machine_local, "{provider:?} runs somewhere");
        }
        let probed = registry.probe_all(&ProbeContext::here(false, true), None).await;
        assert_eq!(probed.len(), 7);
        for probe in &probed {
            let caps = registry.get(probe.provider).unwrap().capabilities();
            if caps.supports_machine_local {
                assert_eq!(probe.state, ProbeState::Unavailable, "{:?} in a sandbox", probe.provider);
            }
        }
        // A pull with no credential and no settings: a refusal has a fixed code.
        let mut refused = 0;
        for provider in VaultProvider::ALL {
            if let Err(err) = registry.pull(SyncLocality::Hub, provider, &req).await {
                assert!(!err.code().is_empty());
                refused += 1;
            }
        }
        assert!(refused > 0);
    }

    /// A provider is asked only where it runs: on the other side a pull, a
    /// push and a live fetch are refused before its adapter hears of them.
    #[tokio::test]
    async fn a_provider_is_never_asked_where_it_does_not_run() {
        use SyncLocality::{Hub, MachinePool};
        let hub_only = memory::MemoryAdapter::new(VaultProvider::Bitwarden).runs_only_at(Hub);
        let machine_only = memory::MemoryAdapter::new(VaultProvider::KeePassXc).runs_only_at(MachinePool);
        let mut registry = ProviderRegistry::empty();
        registry.register(Box::new(hub_only.clone()));
        registry.register(Box::new(machine_only.clone()));
        let pull = PullRequest { source_id: "vs_a".into(), ..Default::default() };
        let push = PushRequest { source_id: "vs_a".into(), op: WritebackOp::Upsert, item: ExternalItem::new("", "New").with(|i| i.password = "pw".into()), base_revision: None, changed: Default::default(), secrets: Default::default(), settings: Default::default() };
        let fetch = JitFetchRequest { source_id: "vs_a".into(), external_id: "1".into(), secrets: Default::default(), settings: Default::default() };
        for (adapter, here, elsewhere) in [(&hub_only, Hub, MachinePool), (&machine_only, MachinePool, Hub)] {
            let provider = adapter.provider;
            assert_eq!(registry.pull(elsewhere, provider, &pull).await.unwrap_err().code(), "provider_unavailable");
            assert_eq!(registry.push(elsewhere, provider, &push).await.unwrap_err().code(), "provider_unavailable");
            assert_eq!(registry.jit_fetch(elsewhere, provider, &fetch).await.unwrap_err().code(), "provider_unavailable");
            let asked = || {
                let vault = adapter.vault.lock().unwrap();
                (vault.pulls, vault.pushes)
            };
            assert_eq!(asked(), (0, 0), "{provider:?} was never asked");
            registry.pull(here, provider, &pull).await.unwrap();
            registry.push(here, provider, &push).await.unwrap();
            assert_eq!(asked(), (1, 1), "{provider:?} runs where it does");
        }
        // The hub-only CLIs, `bw` among them, as their own adapters say.
        let registry = ProviderRegistry::with_defaults();
        for provider in [VaultProvider::Bitwarden, VaultProvider::ProtonPass, VaultProvider::Keeper] {
            assert_eq!(registry.pull(MachinePool, provider, &pull).await.unwrap_err().code(), "provider_unavailable", "{provider:?}");
        }
    }

    #[test]
    fn a_pull_is_bounded_and_keeps_only_what_the_vault_keeps() {
        let login = |id: &str| ExternalItem::new(id, "L").with(|i| i.password = "pw".into());
        let note = ExternalItem::new("n", "A note").with(|i| i.notes = Some("text".into()));
        let long = ExternalItem::new("long", "L").with(|i| {
            i.password = "pw".into();
            i.notes = Some("é".repeat(20_000));
            i.urls = vec!["https://a.example".into(), format!("https://b.example/{}", "x".repeat(3000))];
        });
        let batch = bounded(PullBatch { items: vec![login("a"), note, long], complete: true, truncated: false });
        assert_eq!(batch.items.len(), 2, "a note with no password or TOTP key is left out");
        assert!(batch.complete && !batch.truncated);
        let cut = &batch.items[1];
        assert!(cut.notes.as_ref().unwrap().len() <= NOTES_BYTES_MOST && cut.urls.len() == 1);
        let many: Vec<ExternalItem> = (0..2000).map(|n| login(&n.to_string()).with(|i| i.notes = Some("x".repeat(4000)))).collect();
        let batch = bounded(PullBatch { items: many, complete: true, truncated: false });
        assert!(batch.truncated && !batch.complete, "past its bytes, the rest left out and never complete");
        assert!(batch.items.iter().map(item_wire_bytes).sum::<usize>() <= PULL_BYTES_MOST);
        // Control characters escape to six bytes each on the wire: counted so.
        let noisy: Vec<ExternalItem> = (0..200).map(|n| login(&n.to_string()).with(|i| i.notes = Some("\u{1}".repeat(NOTES_BYTES_MOST)))).collect();
        let raw: usize = noisy.iter().map(item_bytes).sum();
        assert!(raw < PULL_BYTES_MOST, "the raw bytes alone fit");
        let batch = bounded(PullBatch { items: noisy, complete: true, truncated: false });
        assert!(batch.truncated && batch.items.iter().map(item_wire_bytes).sum::<usize>() <= PULL_BYTES_MOST, "on the wire they do not");
    }

    #[test]
    fn error_codes_round_trip_and_never_carry_text() {
        for err in [SyncError::NotYetImplemented, SyncError::Locked, SyncError::NeedsPermission, SyncError::BadCredential, SyncError::NotFound, SyncError::ReadOnly, SyncError::TimedOut] {
            assert_eq!(SyncError::from_code(err.code()), err);
            assert!(pill_proto::vault::error_code_ok(err.code()));
        }
        assert!(pill_proto::vault::error_code_ok(SyncError::from_code("weird code; rm -rf").code()));
    }

    #[test]
    fn a_scope_takes_by_vault_and_domain() {
        let item = ExternalItem::new("1", "GitHub").with(|i| {
            i.vault = Some("Work".into());
            i.urls = vec!["https://github.com/login".into()];
        });
        assert!(scope_takes(&VaultSourceScope::default(), &item));
        assert!(scope_takes(&VaultSourceScope { vaults: vec!["work".into()], ..Default::default() }, &item));
        assert!(!scope_takes(&VaultSourceScope { vaults: vec!["Personal".into()], ..Default::default() }, &item));
        assert!(scope_takes(&VaultSourceScope { allow_domains: vec!["github.com".into()], ..Default::default() }, &item));
        assert!(!scope_takes(&VaultSourceScope { allow_domains: vec!["gitlab.com".into()], ..Default::default() }, &item));
        assert!(!scope_takes(&VaultSourceScope { deny_domains: vec!["github.com".into()], ..Default::default() }, &item));
        let bare = ExternalItem::new("2", "Wifi");
        assert!(!scope_takes(&VaultSourceScope { allow_domains: vec!["github.com".into()], ..Default::default() }, &bare), "no url: only when none are named");
    }
}
