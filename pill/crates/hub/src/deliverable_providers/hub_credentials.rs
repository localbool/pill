//! The hub's own credentials for its deliverable providers: Google
//! Workspace's documents synced with the connected `dev.pill.google-workspace`
//! integration's sign-in, as the integration grants it to whoever asks.
//!
//! - **Who may use which account.** A thread uses a profile only where the
//!   record grants it (`pill_record::resolve_integration_access_for_thread`:
//!   its reach, sealed projects, profile grants and level); the member (or
//!   the hub) any signed-in profile of an enabled connection. With more than
//!   one, the one named (`ProviderCallCtx::account`, a profile's id or
//!   slug), else the default one; else none, never a guess.
//! - **Read-only, twice over.** A token is Read-only where its level is, or
//!   where Google granted none of the Docs, Sheets and Slides write scopes
//!   (a grant that says no scopes at all is taken as Read-only); a push
//!   further needs the very kind's scope ([`ProviderToken::may_write`]).
//! - **Renewal.** A token is renewed by the hub's one renewal of hosted MCP
//!   sign-ins ([`crate::mcp_proxy::McpHub::fresh_sign_in`]), under the same
//!   lock per sign-in as a proxied call's, so a rotated refresh token is
//!   never lost or renewed twice.
//! - **Disconnect.** `forget` lets the sign-ins go as a disconnect does
//!   ([`crate::remote_mcp_oauth::forget_sign_ins`]).
//!
//! Never a token in an answer, an error or a log.

use std::sync::Weak;

use pill_proto::{Actor, CapabilityTier, Command, IntegrationConnectionRow, IntegrationProfileRow, ProfileAuthState};
use pill_record::SqliteStore;

use super::google_workspace;
use super::{ProviderCallCtx, ProviderCredentials, ProviderError, ProviderToken};
use crate::deliverables::BoxFut;
use crate::remote_mcp::{token_key, GrantedScope, RemoteMcpTokenStore, RemoteMcpTokens};
use crate::way_in::WayIn;

/// The integration Google Workspace's documents are synced with, by its
/// catalog id: the one the record's connections and profiles, and the key
/// store's sign-ins, name (`dev.pill.google-workspace`'s, `dev.pill.` left
/// off: `crate::integrations::catalog_id`).
pub const GOOGLE_WORKSPACE_INTEGRATION: &str = "google-workspace";
/// The same integration by its manifest's id.
pub const GOOGLE_WORKSPACE_MANIFEST: &str = "dev.pill.google-workspace";

/// The profile slug picked among several signed in, where none is named.
const DEFAULT_PROFILE: &str = "default";

/// The write scopes any one of which a Read-write grant holds.
const WRITE_SCOPES: [&str; 4] = [
    "https://www.googleapis.com/auth/documents",
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/presentations",
    "https://www.googleapis.com/auth/drive",
];

/// The connected integrations' sign-ins, read through the hub.
pub struct HubProviderCredentials {
    way: Weak<WayIn>,
}

/// A profile (or, with none, the connection as a whole) the caller may use.
#[derive(Clone, Debug)]
struct Usable {
    profile: Option<String>,
    slug: Option<String>,
    tier: CapabilityTier,
}

impl HubProviderCredentials {
    pub fn new(way: Weak<WayIn>) -> HubProviderCredentials {
        HubProviderCredentials { way }
    }

    fn way(&self) -> Result<std::sync::Arc<WayIn>, ProviderError> {
        self.way.upgrade().ok_or_else(|| ProviderError::Unavailable("the hub is stopping".into()))
    }

    /// The profiles `ctx`'s caller may use for Google Workspace, as the
    /// record grants them and at the level a hosted server's call through
    /// the hub runs at ([`crate::mcp_proxy::bridged_tier`], as the proxy
    /// holds the same sign-in for the same thread: its grant at the
    /// thread's own runtime, held to the manifest's levels and to
    /// `runtime.proxy_max_tier`), narrowed to the account named. No caller,
    /// or one that is neither the member, the hub nor a thread: none.
    async fn usable(way: &WayIn, ctx: &ProviderCallCtx) -> Result<Vec<Usable>, ProviderError> {
        let Some(actor) = ctx.actor.clone() else { return Err(ProviderError::NotConnected("no caller was named for Google Workspace".into())) };
        let entry = way.custom_plugins.for_agents().get(GOOGLE_WORKSPACE_INTEGRATION).cloned().ok_or_else(not_connected)?;
        let now = way.clock.now();
        let found = way
            .record
            .read(move |store| {
                let connection = store.integration_connection_of(GOOGLE_WORKSPACE_INTEGRATION)?;
                if !connection.is_some_and(|c| c.enabled) {
                    return Ok(Err(not_connected()));
                }
                let every = store.integration_profiles_of(GOOGLE_WORKSPACE_INTEGRATION)?;
                let signed: Vec<&IntegrationProfileRow> = every.iter().filter(|p| p.auth_state == ProfileAuthState::Ok).collect();
                let options: Vec<Option<&IntegrationProfileRow>> = if every.is_empty() { vec![None] } else { signed.into_iter().map(Some).collect() };
                let mut usable = Vec::new();
                match &actor {
                    Actor::Member { .. } | Actor::Hub => {
                        for profile in options {
                            let own = profile.map_or(CapabilityTier::Admin, |p| p.capability_tier);
                            let Some(tier) = crate::integrations::effective_tier(&entry, own) else { continue };
                            usable.push(Usable { profile: profile.map(|p| p.id.to_string()), slug: profile.map(|p| p.slug.clone()), tier });
                        }
                    }
                    Actor::Thread { thread } => {
                        let Some(row) = store.find::<pill_proto::Thread>(thread.as_str())? else { return Ok(Err(not_connected())) };
                        // Where the thread's turns run, as the proxy asks it: an
                        // unknown one is held to a grant of everywhere alone.
                        let runtime = pill_record::runtime_of(store, &row)?;
                        for profile in options {
                            let Some(access) = pill_record::resolve_integration_access_for_thread(store, thread, GOOGLE_WORKSPACE_INTEGRATION, profile.map(|p| &p.id), runtime.as_ref(), now)? else { continue };
                            let own = profile.map_or(CapabilityTier::Admin, |p| p.capability_tier);
                            // Called by the hub, never by the thread's own machine.
                            let Some(tier) = crate::mcp_proxy::bridged_tier(&entry, access.capability_tier, own, true) else { continue };
                            usable.push(Usable { profile: profile.map(|p| p.id.to_string()), slug: profile.map(|p| p.slug.clone()), tier });
                        }
                    }
                    _ => return Ok(Err(ProviderError::NotConnected("only the member or a thread reaches Google Workspace".into()))),
                }
                Ok(Ok(usable))
            })
            .await
            .map_err(|err| ProviderError::Unavailable(format!("the record could not be read: {err}")))??;
        Ok(match ctx.account.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
            Some(named) => found.into_iter().filter(|u| u.profile.as_deref() == Some(named) || u.slug.as_deref() == Some(named)).collect(),
            None => found,
        })
    }

    /// `ctx`'s caller's token, renewed where it runs out or `stale` was
    /// refused.
    async fn resolve(&self, ctx: &ProviderCallCtx, stale: Option<&str>) -> Result<ProviderToken, ProviderError> {
        let way = self.way()?;
        let named = ctx.account.as_deref().map(str::trim).is_some_and(|a| !a.is_empty());
        let usable = Self::usable(&way, ctx).await?;
        let store = RemoteMcpTokenStore::new(way.keys.clone());
        let signed_in: Vec<Usable> = usable.into_iter().filter(|u| store.holds(&token_key(GOOGLE_WORKSPACE_INTEGRATION, u.profile.as_deref()))).collect();
        let chosen = pick(&signed_in).ok_or_else(|| match (named, signed_in.len()) {
            (true, _) => ProviderError::NotConnected("the Google account this copy was synced with isn't signed in, or isn't this caller's: sign it in again, or name another".into()),
            (false, 0) => not_connected(),
            (false, _) => ProviderError::Invalid("more than one Google account is signed in and none is the default: name the account".into()),
        })?;
        let key = token_key(GOOGLE_WORKSPACE_INTEGRATION, chosen.profile.as_deref());
        let tokens = match way.mcp.get() {
            Some(mcp) => mcp.fresh_sign_in(&key, &google_workspace::SERVERS, GOOGLE_WORKSPACE_INTEGRATION, stale).await.map_err(refusal)?,
            // No hub of MCP servers (a hub's tests): what is kept, as it is.
            None => {
                let (tokens, _) = store.load(&key).ok_or_else(not_connected)?;
                if stale.is_some_and(|used| used == tokens.access_token) || !google_workspace::SERVERS.iter().all(|url| tokens.signed_in_on_origin(url)) {
                    return Err(not_connected());
                }
                tokens
            }
        };
        Ok(token_of(&tokens, chosen.tier, chosen.profile))
    }
}

/// Why a sign-in was not had ([`crate::mcp_proxy::McpHub::fresh_sign_in`]),
/// as a provider's failure: Google away for now is never said to be an
/// account not connected, which signing in again would not mend, and is said
/// of Google: the member reads it on the copy's own buttons, where "this
/// hosted MCP server" names nothing they know.
fn refusal(why: &'static str) -> ProviderError {
    if why == crate::mcp_proxy::REMOTE_AWAY {
        ProviderError::Unavailable("Google could not be reached, or answered with an error: try again shortly".to_owned())
    } else {
        ProviderError::NotConnected(why.to_owned())
    }
}

/// The profile used among those signed in: the only one; else the default
/// one (or the connection's own); else none (never a guess: the caller names
/// the account).
fn pick(signed_in: &[Usable]) -> Option<Usable> {
    if let [one] = signed_in {
        return Some(one.clone());
    }
    signed_in
        .iter()
        .find(|u| u.slug.as_deref() == Some(DEFAULT_PROFILE))
        .or_else(|| signed_in.iter().find(|u| u.profile.is_none()))
        .cloned()
}

/// A sign-in as a provider's token: Read-only by its level or by what
/// Google granted.
fn token_of(tokens: &RemoteMcpTokens, tier: CapabilityTier, account: Option<String>) -> ProviderToken {
    let granted: Vec<String> = match tokens.granted_scope.scope() {
        GrantedScope::Said(scopes) => scopes.split_whitespace().map(str::to_owned).collect(),
        // Said nowhere, or unreadable: no write is taken as granted.
        _ => Vec::new(),
    };
    let writes = granted.iter().any(|scope| WRITE_SCOPES.contains(&scope.as_str()));
    ProviderToken { access_token: tokens.access_token.clone(), read_only: tier == CapabilityTier::ReadOnly || !writes, granted: Some(granted), account }
}

/// The copies an `integration.disconnect` or `integration.profile_remove`
/// leaves to let go, read before it is applied: the integration's id and,
/// for a profile's removal, the profile's; none for an integration no
/// provider stands for, or any other command
/// ([`super::ProviderService::purge_for_integration`]).
pub fn copies_to_purge(store: &SqliteStore, command: &Command) -> Result<Option<(String, Option<String>)>, pill_record::StoreError> {
    let (integration, profile) = match command {
        Command::IntegrationDisconnect(disconnect) => match store.find::<IntegrationConnectionRow>(disconnect.connection.as_str())? {
            Some(connection) => (connection.integration_id, None),
            None => return Ok(None),
        },
        Command::IntegrationProfileRemove(remove) => match store.find::<IntegrationProfileRow>(remove.profile.as_str())? {
            Some(profile) => (profile.integration_id, Some(profile.id.to_string())),
            None => return Ok(None),
        },
        _ => return Ok(None),
    };
    Ok(super::provider_of_integration(&integration).map(|_| (integration, profile)))
}

/// The sign-ins `forget` lets go of whatever the record still holds: a
/// profile named by its id (its row may be gone already: a profile's
/// removal is applied before its copies are let go, and a replay runs after
/// it), or with none named, the connection's own.
fn forget_keys(named: Option<&str>) -> Vec<String> {
    match named.map(str::trim) {
        None => vec![token_key(GOOGLE_WORKSPACE_INTEGRATION, None)],
        Some(named) => match pill_proto::IntegrationProfileId::parse(named) {
            Ok(id) => vec![token_key(GOOGLE_WORKSPACE_INTEGRATION, Some(id.as_str()))],
            Err(_) => Vec::new(),
        },
    }
}

fn not_connected() -> ProviderError {
    ProviderError::NotConnected("Google Workspace isn't connected to Pill: connect it in Settings, Integrations, to pull a copy".into())
}

impl ProviderCredentials for HubProviderCredentials {
    fn token<'a>(&'a self, provider: &'a str, ctx: &'a ProviderCallCtx) -> BoxFut<'a, Result<ProviderToken, ProviderError>> {
        Box::pin(async move {
            if provider != google_workspace::ID {
                return Err(ProviderError::NotConnected("that provider isn't connected to Pill".into()));
            }
            self.resolve(ctx, None).await
        })
    }

    fn refresh<'a>(&'a self, provider: &'a str, ctx: &'a ProviderCallCtx, stale: &'a str) -> BoxFut<'a, Result<ProviderToken, ProviderError>> {
        Box::pin(async move {
            if provider != google_workspace::ID {
                return Err(ProviderError::NotConnected("that provider isn't connected to Pill".into()));
            }
            self.resolve(ctx, Some(stale)).await
        })
    }

    /// The sign-ins of `account` (a profile's id or slug), or of every
    /// profile and the connection's own, let go as a disconnect lets them
    /// go: how many were kept.
    fn forget<'a>(&'a self, provider: &'a str, account: Option<&'a str>) -> BoxFut<'a, usize> {
        Box::pin(async move {
            let Ok(way) = self.way() else { return 0 };
            if provider != google_workspace::ID {
                return 0;
            }
            let named = account.map(str::to_owned);
            let profiles = way
                .record
                .read(|store| store.integration_profiles_of(GOOGLE_WORKSPACE_INTEGRATION))
                .await
                .unwrap_or_default();
            let mut keys: Vec<String> = profiles
                .iter()
                .filter(|p| named.as_deref().is_none_or(|named| p.id.as_str() == named || p.slug == named))
                .map(|p| token_key(GOOGLE_WORKSPACE_INTEGRATION, Some(p.id.as_str())))
                .collect();
            keys.extend(forget_keys(named.as_deref()));
            keys.sort();
            keys.dedup();
            let store = RemoteMcpTokenStore::new(way.keys.clone());
            let held = keys.iter().filter(|key| store.holds(key)).count();
            crate::remote_mcp_oauth::forget_sign_ins(&way, &keys);
            held
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_mcp::KeptGrant;

    fn kept(scope: Option<&str>) -> RemoteMcpTokens {
        serde_json::from_value(serde_json::json!({ "access_token": "ya29.kept-0123456789" })).map(|tokens: RemoteMcpTokens| RemoteMcpTokens { granted_scope: scope.map_or(KeptGrant::Unsaid, |s| KeptGrant::Said(s.to_owned())), ..tokens }).unwrap()
    }

    fn usable(profile: &str, slug: &str) -> Usable {
        Usable { profile: Some(profile.into()), slug: Some(slug.into()), tier: CapabilityTier::Standard }
    }

    #[test]
    fn the_account_is_the_only_one_else_the_default_never_a_guess() {
        let (work, home) = (usable("prf_w", "work"), usable("prf_d", DEFAULT_PROFILE));
        assert_eq!(pick(std::slice::from_ref(&work)).and_then(|u| u.profile).as_deref(), Some("prf_w"));
        assert_eq!(pick(&[work.clone(), home.clone()]).and_then(|u| u.profile).as_deref(), Some("prf_d"), "default");
        assert!(pick(&[work, usable("prf_x", "x")]).is_none(), "ambiguous: the caller names the account");
        assert!(pick(&[]).is_none());
    }

    #[test]
    fn google_away_is_said_of_google_and_never_as_not_connected() {
        let away = refusal(crate::mcp_proxy::REMOTE_AWAY);
        assert!(matches!(away, ProviderError::Unavailable(_)), "{away:?}");
        assert_eq!(away.message(), "Google could not be reached, or answered with an error: try again shortly");
        let lapsed = refusal("sign in again");
        assert!(matches!(lapsed, ProviderError::NotConnected(_)), "{lapsed:?}");
        assert_eq!(lapsed.message(), "sign in again");
    }

    #[test]
    fn a_profile_named_by_its_id_is_let_go_even_once_its_row_is_gone() {
        let id = pill_proto::IntegrationProfileId::parse("ipf_01M97EWDP5QCEZDEZM20FGYDE0").unwrap();
        assert_eq!(forget_keys(Some(id.as_str())), vec![token_key(GOOGLE_WORKSPACE_INTEGRATION, Some(id.as_str()))]);
        assert_eq!(forget_keys(Some(" ipf_01M97EWDP5QCEZDEZM20FGYDE0 ")), vec![token_key(GOOGLE_WORKSPACE_INTEGRATION, Some(id.as_str()))], "trimmed");
        // A slug names a profile only by its row: nothing more without it.
        assert!(forget_keys(Some("work")).is_empty());
        assert_eq!(forget_keys(None), vec![token_key(GOOGLE_WORKSPACE_INTEGRATION, None)], "the connection's own");
    }

    #[test]
    fn a_token_is_read_only_by_its_level_or_by_what_google_granted() {
        let docs = "openid https://www.googleapis.com/auth/documents https://www.googleapis.com/auth/drive.file";
        let writes = token_of(&kept(Some(docs)), CapabilityTier::Standard, Some("prf_1".into()));
        assert!(!writes.read_only && writes.may_write(super::super::ProviderDocKind::Document) && !writes.may_write(super::super::ProviderDocKind::Spreadsheet));
        assert_eq!(writes.account.as_deref(), Some("prf_1"));
        assert!(token_of(&kept(Some(docs)), CapabilityTier::ReadOnly, None).read_only, "its level");
        assert!(token_of(&kept(Some("openid https://www.googleapis.com/auth/documents.readonly")), CapabilityTier::Standard, None).read_only, "no write scope granted");
        assert!(token_of(&kept(None), CapabilityTier::Standard, None).read_only, "no scope said: none taken as granted");
        assert!(!format!("{writes:?}").contains("ya29"));
    }

    /// Which Google accounts a caller may use, and which sign-ins are let go,
    /// are read past another integration's connection or profile that does not
    /// read; Google Workspace's own that does not is an error, and lets go of
    /// no more than what is named without it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn google_accounts_are_read_past_another_integrations_rows() {
        use crate::integrations::tests::{Unread, UnreadHub};
        let w = UnreadHub::new("google-past", &[GOOGLE_WORKSPACE_INTEGRATION, "docker"]).await;
        let way = &w.hub.way;
        let profile = w.hub.record.read(|store| store.integration_profiles_of(GOOGLE_WORKSPACE_INTEGRATION)).await.unwrap().remove(0).id;
        let usable = async |actor: Actor| HubProviderCredentials::usable(way, &ProviderCallCtx::of(&actor, None)).await.map(|found| found.into_iter().map(|u| u.slug.unwrap()).collect::<Vec<_>>());
        let uses = async || (usable(Actor::Hub).await, usable(Actor::Thread { thread: w.thread.clone() }).await);
        // Its sign-in kept, then let go: how many were.
        let credentials = HubProviderCredentials::new(std::sync::Arc::downgrade(way));
        let key = token_key(GOOGLE_WORKSPACE_INTEGRATION, Some(profile.as_str()));
        let let_go = async || {
            RemoteMcpTokenStore::new(way.keys.clone()).save(&key, &kept(None), 1).unwrap();
            credentials.forget(google_workspace::ID, None).await
        };
        let work = || Ok(vec!["work".to_owned()]);
        assert_eq!((uses().await, let_go().await), ((work(), work()), 1), "the premise");
        for table in [Unread::CONNECTIONS, Unread::PROFILES] {
            let said = w.spoiled(table, "docker", async { (uses().await, let_go().await) }).await;
            assert_eq!(said, ((work(), work()), 1), "another's {table}");
            let (hub, thread) = w.spoiled(table, GOOGLE_WORKSPACE_INTEGRATION, uses()).await;
            assert!(matches!((&hub, &thread), (Err(ProviderError::Unavailable(_)), Err(ProviderError::Unavailable(_)))), "its own {table}: {hub:?} {thread:?}");
        }
        assert_eq!(w.spoiled(Unread::PROFILES, GOOGLE_WORKSPACE_INTEGRATION, let_go()).await, 0, "its own: the connection's sign-in alone, and none is kept");
        w.end().await;
    }
}
