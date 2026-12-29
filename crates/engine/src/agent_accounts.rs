//! AgentAccounts — the logins of every agent CLI on this device that has one
//! (feature-inventory §3.7 "Agent accounts"; port of zeron's
//! `agent-accounts.ts`).
//!
//! Grok, Devin, OpenCode, Pi and Hermes live in [`stores`] (credential
//! formats and detection), [`oauth`] (the sign-ins the engine drives itself)
//! and [`usage`] (their quota probes); each module documents per provider
//! what is supported and why. In short:
//!
//! | agent    | detect | switch | add account                    | usage |
//! |----------|--------|--------|--------------------------------|-------|
//! | Grok     | yes    | yes    | `grok login --device-auth`     | yes   |
//! | Devin    | yes    | yes    | ACP `authenticate` (loopback)  | yes   |
//! | OpenCode | yes    | yes²   | ChatGPT loopback, Copilot code | yes   |
//! | Pi       | yes    | yes²   | ChatGPT loopback, Copilot code | yes   |
//! | Hermes   | yes    | no¹    | `hermes auth add` (device code) | yes  |
//!
//! ¹ Hermes keeps every account in its own credential pool and rotates
//! through it itself; zeron lists the pool and adds to it through Hermes'
//! own CLI, but never rewrites it.
//!
//! ² Per model provider: these agents keep one login per provider in one
//! store, and a run reads the entry of its model's provider. Each row
//! carries its provider (`AgentAccount::provider`); rows sharing one form a
//! group with at most one in use, and switching (or a new sign-in) rewrites
//! that provider's entry alone — a ChatGPT switch never touches the Claude
//! or Copilot login beside it.
//!
//! The original four providers each store exactly one live login:
//!
//! - **Claude Code** — credentials in `~/.claude/.credentials.json`
//!   or, on macOS, the Keychain item `Claude Code-credentials`; the account
//!   identity (`oauthAccount`, `userID`) lives in `~/.claude.json`.
//!   `$CLAUDE_CONFIG_DIR` relocates both, and Claude Code's settings the
//!   credentials alone
//!   ([`zeron_harness::claude::refresh_lock::login_store_over`]).
//! - **Codex** — `$CODEX_HOME/auth.json` (default `~/.codex`): a ChatGPT OAuth
//!   token set (identity inside the `id_token` JWT) or a raw API key.
//! - **Cursor** — `~/.cursor/sdk/auth.json`: the Cursor SDK's credential store
//!   (`StoredSdkCredentials`) holding the named, expiring user API key its
//!   browser login mints. Deliberately SEPARATE from `cursor-agent login`'s
//!   whole-account session tokens, which zeron never reads.
//! - **Antigravity** — its ACP server keeps one Google login per
//!   `GEMINI_HOME`: a token blob in the macOS Keychain (service `gemini`) or
//!   `antigravity-acp/acp_token.json`, plus the method in `settings.json`.
//!   The blob carries no identity and is never read — the login is listed
//!   from the method and the token's PRESENCE only, active and unswitchable.
//!
//! Claude-swap mechanics:
//!
//! 1. **Detect** the live login of each CLI and auto-snapshot it into a slot
//!    under `{data_dir}/agent-accounts/{harness}/{slotId}.json` — the current
//!    session is always backed up before any swap, and refreshed tokens stay
//!    current.
//! 2. **Swap** (`activate`): overwrite the CLI's credential store (and, for
//!    Claude, merge the identity back into `~/.claude.json`) with a saved slot.
//!    Claude's credential blob is overloaded: `claudeAiOauth` is per-account,
//!    but sibling keys such as `mcpOAuth` are machine-shared MCP/plugin tokens.
//!    Activate splices those live shared fields onto the target login so a
//!    switch does not force every MCP server to re-auth.
//! 3. **Add** (`start_login`…): drive an OAuth flow for a NEW account without
//!    touching the live one (unless it re-signs the live account in, or there
//!    is no live login) — the way each CLI signs in itself: the browser
//!    redirects to a loopback callback that finishes the login unattended.
//!    Claude runs the CLI's PKCE flow against our own `localhost:<port>/callback`
//!    (pasting the code is only the fallback when no port can be bound);
//!    Codex spawns `codex login` against a throwaway `CODEX_HOME` and polls
//!    until its loopback callback lands; Antigravity runs its server's
//!    `authenticate`. A login run for ANOTHER device (`requester`) publishes
//!    its callback port to [`zeron_preview::login`], so the requester can
//!    forward its own loopback to it over the P2P link.
//!
//! Usage probes: all three providers expose the rate-limit view their own CLIs render
//! (`/usage` in Claude Code, `/status` in Codex; Cursor's key has no quota view,
//! so the probe exchanges it for a dashboard session and reads the
//! `GetCurrentPeriodUsage` call the Cursor app itself makes). Usage is
//! stale-while-revalidate: every list serves each account's last good probe
//! (persisted to `agent-accounts/usage-cache.json`, so it survives restarts)
//! with its fetch time; only `force_usage` hits the network, probing all
//! accounts concurrently. The UI paints from a plain list, then forces one to
//! update in place. A failed probe keeps the last good windows, records why
//! (shown instead of "Usage unavailable"), and backs off — honouring
//! `Retry-After` — before that account is probed again. Only 401/403 counts
//! as a rejected token (and only then is a saved Claude slot refreshed).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as BASE64_URL;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use zeron_harness::claude::refresh_lock::LoginStore;
use zeron_proto::{
    AgentAccount, AgentAccountWarning, AgentAccountsSnapshot, AgentAuthKind, AgentLoginMode,
    AgentLoginPoll, AgentLoginStart, AgentLoginStatus, AgentUsageWindow, CodexResetCredit,
    CodexResetCredits, CodexResetOutcome, HarnessId,
};

use crate::repos::home_dir;
use crate::{EngineError, new_id, now_ms};

/// What a relayed sign-in callback answered ([`AgentAccounts::relay_callback`]):
/// the device that caught the browser redirect answers the browser alike.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayedCallback {
    pub status: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
}

mod api_keys;
mod muse;
mod pins;
mod oauth;
mod opencode_own;
mod registry_login;
#[cfg(test)]
mod provider_tests;
pub use muse::MuseRunEnvironment;
pub use pins::{ChatPin, PinHook, PinRunEnvironment};
mod stores;
mod usage;

// Claude Code's public OAuth client (the one the CLI itself uses for the manual
// "paste the code" flow — no secret involved, PKCE carries the proof).
const CLAUDE_CLIENT_ID: &str = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const CLAUDE_REDIRECT: &str = "https://console.anthropic.com/oauth/code/callback";
const CLAUDE_SCOPES: &str = "org:create_api_key user:profile user:inference";
const CLAUDE_TOKEN_URL: &str = "https://console.anthropic.com/v1/oauth/token";
const CLAUDE_PROFILE_URL: &str = "https://api.anthropic.com/api/oauth/profile";
const CLAUDE_USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";
// Claude Code 2.1.x's automatic (loopback) login: the claude.ai authorize
// page, the token endpoint it exchanges at, the page it sends the browser to
// once the code is redeemed, and the scopes it asks for.
const CLAUDE_LOOPBACK_AUTHORIZE_URL: &str = "https://claude.com/cai/oauth/authorize";
const CLAUDE_LOOPBACK_TOKEN_URL: &str = "https://platform.claude.com/v1/oauth/token";
const CLAUDE_LOOPBACK_SUCCESS_URL: &str =
    "https://platform.claude.com/oauth/code/success?app=claude-code";
const CLAUDE_LOOPBACK_SCOPES: &str = "org:create_api_key user:profile user:inference \
     user:sessions:claude_code user:mcp_servers user:file_upload user:plugins";
const CODEX_USAGE_URL: &str = "https://chatgpt.com/backend-api/wham/usage";
const CODEX_RESET_CREDITS_URL: &str =
    "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const CODEX_CONSUME_RESET_URL: &str =
    "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume";
/// The Cursor dashboard's current-period usage RPC (Connect-style POST).
const CURSOR_CURRENT_PERIOD_USAGE: &str = "aiserver.v1.DashboardService/GetCurrentPeriodUsage";
/// The Grok Bot ("sand") quota: its own weekly window, separate from the plan's
/// monthly buckets.
const CURSOR_SAND_USAGE: &str = "aiserver.v1.DashboardService/GetSandUsageStatus";
const CURSOR_DEFAULT_BACKEND: &str = "https://api2.cursor.sh";

/// Claude Code stores these next to `claudeAiOauth` in the same credential
/// blob, but they are machine-shared (MCP server OAuth, plugin secrets) and
/// rotate independently of any account slot. On activate the live copies win.
const CLAUDE_SHARED_CREDENTIAL_KEYS: &[&str] = &[
    "mcpOAuth",
    "mcpOAuthClientConfig",
    "mcpXaaIdp",
    "mcpXaaIdpConfig",
    "pluginSecrets",
];

/// A forced list re-probes an account only when its last attempt is older
/// than this — the page's paint-then-refresh pair and Refresh mashing must
/// not multiply provider calls (Anthropic's usage endpoint 429s eagerly).
const FORCED_MIN_INTERVAL: Duration = Duration::from_secs(30);
/// How long a Claude login swap waits for Claude Code to finish saving a
/// refresh it has in flight (its token POST alone may take 30s).
const CLAUDE_REFRESH_LOCK_WAIT: Duration = Duration::from_secs(45);
/// How long a live Claude credential read is reused (see
/// [`AgentAccounts::read_claude_credentials_cached`]).
const CLAUDE_CREDENTIALS_TTL: Duration = Duration::from_secs(10);
/// An abandoned login flow (dialog dismissed without Cancel) is reaped past this.
const FLOW_TTL: Duration = Duration::from_secs(15 * 60);
const HTTP_TIMEOUT: Duration = Duration::from_secs(8);

/// A failed identity lookup is retried no sooner than this — an offline
/// device must not call the profile endpoint on every list.
const IDENTITY_RETRY: Duration = Duration::from_secs(5 * 60);

/// A remembered identity lookup (see `Inner::identities`).
#[derive(Clone)]
enum IdentityLookup {
    Known(String, SlotProfile),
    Failed(Instant),
}

/// Filesystem knobs — env-resolved in production ([`AgentAccountsConfig::detect`]),
/// explicit in tests.
#[derive(Debug, Clone)]
pub struct AgentAccountsConfig {
    /// Engine data dir; slots live under `{data_dir}/agent-accounts/`.
    pub data_dir: PathBuf,
    /// Claude config dir (`$CLAUDE_CONFIG_DIR` or `~/.claude`). The login is
    /// in [`Self::claude_sign_in_dir`], which settings may put elsewhere.
    pub claude_config_dir: PathBuf,
    /// Where Claude Code keeps its login (`.credentials.json`) and holds its
    /// refresh lock. `None` (production): this, the identity file and the
    /// Keychain service are looked up at each use, by an administrator's
    /// settings, its home's and this process's environment
    /// ([`zeron_harness::claude::refresh_lock::login_store`]). Tests name one,
    /// and are then told nothing of this machine's.
    pub claude_sign_in_dir: Option<PathBuf>,
    /// Claude identity file (`~/.claude.json`, or `$CLAUDE_CONFIG_DIR/.claude.json`),
    /// where [`Self::claude_sign_in_dir`] is named.
    pub claude_config_file: PathBuf,
    /// Codex home (`$CODEX_HOME` or `~/.codex`) — holds `auth.json`.
    pub codex_home: PathBuf,
    /// The Cursor SDK's credential store (`~/.cursor/sdk/auth.json`): the
    /// named, expiring API key minted by its browser login. SEPARATE from
    /// `cursor-agent login`'s session tokens — deliberately never read.
    pub cursor_sdk_auth_file: PathBuf,
    /// macOS Keychain service holding Claude Code's credentials, or `None`
    /// to use `.credentials.json` only (tests — a temp config must never
    /// read or write the real login). Its name is this one only where
    /// [`Self::claude_sign_in_dir`] is named. See [`claude_keychain_service`].
    pub claude_keychain_service: Option<String>,
    /// Antigravity's `GEMINI_HOME` (`None`: unresolvable — no Antigravity row).
    pub antigravity_home: Option<PathBuf>,
    /// Whether Antigravity's Keychain token counts (macOS production); tests
    /// look at the temp token files only.
    pub antigravity_keychain: bool,
    /// Grok's `GROK_HOME` (default `~/.grok`) — holds `auth.json`.
    pub grok_home: PathBuf,
    /// Devin's `credentials.toml` (`$XDG_DATA_HOME/devin/`, default
    /// `~/.local/share/devin/`).
    pub devin_credentials_file: PathBuf,
    /// OpenCode's `auth.json` (`$XDG_DATA_HOME/opencode/`, default
    /// `~/.local/share/opencode/`).
    pub opencode_auth_file: PathBuf,
    /// Pi's agent dir (`$PI_CODING_AGENT_DIR`, default `~/.pi/agent`) —
    /// holds `auth.json`.
    pub pi_agent_dir: PathBuf,
    /// Hermes' `HERMES_HOME` (default `~/.hermes`) — holds `auth.json`.
    pub hermes_home: PathBuf,
    /// The user's real config root (`$XDG_CONFIG_HOME` or `~/.config`): what
    /// each zeron-kept Muse account's root mirrors (see [`muse`]).
    pub muse_config_root: PathBuf,
}

impl AgentAccountsConfig {
    /// Production resolution: `CODEX_HOME` relocates the Codex auth file; where
    /// Claude's login is, is looked up at each use ([`Self::claude_store`]).
    pub fn detect(data_dir: &Path) -> Self {
        let env_dir = |name: &str| {
            std::env::var_os(name)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
        };
        let claude_dir = env_dir("CLAUDE_CONFIG_DIR");
        let claude_config_file = match &claude_dir {
            Some(dir) => dir.join(".claude.json"),
            None => home_dir().join(".claude.json"),
        };
        // A Cloud device's logins are files the credential broker writes;
        // it never has (or prompts for) a keychain.
        let keychain = cfg!(target_os = "macos") && !crate::runner::is_cloud_platform();
        Self {
            data_dir: data_dir.to_path_buf(),
            claude_keychain_service: keychain
                .then(|| claude_keychain_service(claude_dir.as_deref().and_then(Path::to_str))),
            claude_config_dir: claude_dir.unwrap_or_else(|| home_dir().join(".claude")),
            claude_sign_in_dir: None,
            claude_config_file,
            codex_home: env_dir("CODEX_HOME").unwrap_or_else(|| home_dir().join(".codex")),
            cursor_sdk_auth_file: home_dir().join(".cursor").join("sdk").join("auth.json"),
            antigravity_home: zeron_harness::acp::antigravity_home().ok(),
            antigravity_keychain: keychain
                && std::env::var_os("AGY_ACP_FORCE_FILE_STORAGE")
                    .is_none_or(|v| !matches!(v.to_str(), Some("1" | "true"))),
            grok_home: stores::default_grok_home(),
            devin_credentials_file: stores::default_devin_credentials_file(),
            opencode_auth_file: stores::default_opencode_auth_file(),
            pi_agent_dir: stores::default_pi_agent_dir(),
            hermes_home: stores::default_hermes_home(),
            muse_config_root: std::env::var_os("XDG_CONFIG_HOME")
                .filter(|dir| !dir.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| home_dir().join(".config")),
        }
    }

    /// Every provider pointed into `root` — never a real login or the
    /// Keychain. For tests.
    #[doc(hidden)]
    pub fn isolated(root: &Path) -> Self {
        Self {
            data_dir: root.join("data"),
            claude_config_dir: root.join("claude"),
            claude_sign_in_dir: Some(root.join("claude")),
            claude_config_file: root.join("claude.json"),
            codex_home: root.join("codex"),
            cursor_sdk_auth_file: root.join("cursor-sdk").join("auth.json"),
            claude_keychain_service: None,
            antigravity_home: Some(root.join("gemini")),
            antigravity_keychain: false,
            grok_home: root.join("grok"),
            devin_credentials_file: root.join("devin").join("credentials.toml"),
            opencode_auth_file: root.join("opencode").join("auth.json"),
            pi_agent_dir: root.join("pi"),
            hermes_home: root.join("hermes"),
            muse_config_root: root.join("xdg-config"),
        }
    }

    /// Where Claude Code keeps its login now.
    fn claude_store(&self) -> ClaudeStore {
        self.claude_store_by(zeron_harness::claude::refresh_lock::login_store)
    }

    /// [`Self::claude_store`], as `found` says where no folder is named here.
    fn claude_store_by(&self, found: impl FnOnce() -> LoginStore) -> ClaudeStore {
        if let Some(dir) = &self.claude_sign_in_dir {
            return ClaudeStore {
                sign_in_dir: dir.clone(),
                config_file: self.claude_config_file.clone(),
                keychain_service: self.claude_keychain_service.clone(),
            };
        }
        let found = found();
        ClaudeStore {
            keychain_service: self
                .claude_keychain_service
                .is_some()
                .then(|| claude_keychain_service(found.named.as_deref())),
            sign_in_dir: found.dir,
            config_file: found.state_file,
        }
    }

    #[cfg(test)]
    fn claude_creds_file(&self) -> PathBuf {
        self.claude_store().creds_file()
    }

    fn codex_auth_file(&self) -> PathBuf {
        self.codex_home.join("auth.json")
    }

    fn root_dir(&self) -> PathBuf {
        self.data_dir.join("agent-accounts")
    }

    /// [`Self::root_dir`], created (or tightened) owner-only — it holds slot
    /// files and every throwaway sign-in home.
    fn private_root(&self) -> std::io::Result<PathBuf> {
        let root = self.root_dir();
        private_dir(&root)?;
        Ok(root)
    }

    fn usage_cache_file(&self) -> PathBuf {
        self.root_dir().join("usage-cache.json")
    }

    fn skipped_claude_file(&self) -> PathBuf {
        self.root_dir().join("skipped-claude-login.json")
    }
}

/// Where Claude Code keeps its login. Looked up once for what reads or
/// replaces one, so that the account, its tokens and the lock are of one login
/// though the settings change meanwhile.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ClaudeStore {
    /// Holds [`Self::creds_file`] and the refresh lock.
    sign_in_dir: PathBuf,
    /// Says which account the login is of.
    config_file: PathBuf,
    /// The macOS Keychain service that goes before the file, if any may.
    keychain_service: Option<String>,
}

impl ClaudeStore {
    fn creds_file(&self) -> PathBuf {
        self.sign_in_dir.join(".credentials.json")
    }

    /// The account key of the login, by its identity alone.
    fn account_key(&self) -> Option<String> {
        claude_account_key(&read_json(&self.config_file)?)
    }

    /// [`Self::account_key`], with the account's email address.
    fn account_identity(&self) -> Option<(String, Option<String>)> {
        claude_account_identity(&read_json(&self.config_file)?)
    }
}

/// The account key `cfg`, what is in Claude's identity file, names.
fn claude_account_key(cfg: &serde_json::Value) -> Option<String> {
    claude_account_identity(cfg).map(|(account_key, _)| account_key)
}

/// The account key `cfg` names, and the email address it gives, if any.
fn claude_account_identity(cfg: &serde_json::Value) -> Option<(String, Option<String>)> {
    let oauth = cfg.get("oauthAccount")?;
    let email = str_field(oauth, "emailAddress");
    let account_key = str_field(oauth, "accountUuid").or_else(|| email.clone())?;
    Some((account_key, email))
}

/// Whether `slot` is of the live account, which may have two: one by its id,
/// and one by its email address, from when its identity gave no id. Two ids are
/// two accounts, though they share an address.
fn claude_same_account(live_key: &str, live_email: Option<&str>, slot: &Slot) -> bool {
    slot.account_key == live_key
        || slot.profile.email == live_key
        || live_email.is_some_and(|email| slot.account_key == email)
}

/// What is in Claude's identity file, to be merged into: nothing where there is
/// none.
///
/// A parse failure on an EXISTING file means "don't touch it", not "start
/// fresh" — writing only our identity fields would destroy the user's entire
/// Claude config. Only a missing file may start from {}.
fn read_claude_identity(
    file: &Path,
) -> Result<serde_json::Map<String, serde_json::Value>, EngineError> {
    match read_json(file) {
        Some(serde_json::Value::Object(map)) => Ok(map),
        Some(_) => Err(EngineError::Other(format!(
            "{} is not a JSON object — not switching.",
            file.display()
        ))),
        None if file.exists() => Err(EngineError::Other(format!(
            "{} exists but could not be parsed — not switching to avoid wiping it. Fix or \
             remove the file and try again.",
            file.display()
        ))),
        None => Ok(Default::default()),
    }
}

/// Claude's identity file as it is, and beside it the same with `change` made,
/// ready to `persist` over it: `None` where that changes nothing. Its folder is
/// made where there is none.
fn stage_claude_identity(
    file: &Path,
    change: impl Fn(&mut serde_json::Map<String, serde_json::Value>),
) -> Result<
    (
        serde_json::Map<String, serde_json::Value>,
        Option<tempfile::NamedTempFile>,
    ),
    EngineError,
> {
    let was = read_claude_identity(file)?;
    let mut map = was.clone();
    change(&mut map);
    if map == was {
        return Ok((was, None));
    }
    if let Some(dir) = file.parent().filter(|dir| !dir.as_os_str().is_empty()) {
        std::fs::create_dir_all(dir).map_err(|err| claude_identity_unwritable(file, &err))?;
    }
    let merged = serde_json::Value::Object(map).to_string();
    // Atomic: Claude Code rewrites this file frequently — a torn write from
    // our side must never be readable as "empty config".
    let staged = stage_file_atomic(file, merged.as_bytes(), false)
        .map_err(|err| claude_identity_unwritable(file, &err))?;
    Ok((was, Some(staged)))
}

/// Put `staged` in place of Claude's identity file, `before` as it was then:
/// made anew if Claude Code has written it since.
fn commit_claude_identity(
    file: &Path,
    before: &serde_json::Map<String, serde_json::Value>,
    staged: Option<tempfile::NamedTempFile>,
    change: impl Fn(&mut serde_json::Map<String, serde_json::Value>),
) -> Result<(), EngineError> {
    let staged = if read_claude_identity(file)? == *before {
        staged
    } else {
        stage_claude_identity(file, change)?.1
    };
    if let Some(staged) = staged {
        staged
            .persist(file)
            .map_err(|err| claude_identity_unwritable(file, &err.error))?;
    }
    Ok(())
}

fn claude_identity_unwritable(file: &Path, err: &dyn std::fmt::Display) -> EngineError {
    EngineError::Other(format!(
        "Claude Code names its account in {}, which Pill couldn't write, so its account can't \
         be changed here. Make that file and its folder writable, then try again. ({err})",
        file.display()
    ))
}

/// What is told where a Claude login couldn't be put back as it was: what is
/// `left` of it, and the way out. Never what the login is.
fn claude_login_not_put_back(left: &str, err: &EngineError) -> EngineError {
    EngineError::Other(format!(
        "Nor could Claude Code's login be put back as it was, so {left}. Run `claude` in a \
         terminal and sign in with /login. ({err})"
    ))
}

/// Where a Claude login that was written may still be, and why it couldn't be
/// taken away from there.
#[derive(Debug)]
struct ClaudeLeft {
    places: String,
    err: EngineError,
}

impl ClaudeLeft {
    fn in_file(store: &ClaudeStore, err: EngineError) -> Self {
        let places = store.creds_file().display().to_string();
        Self { places, err }
    }

    #[cfg(target_os = "macos")]
    fn in_keychain(err: EngineError) -> Self {
        let places = "macOS Keychain".to_string();
        Self { places, err }
    }

    fn and(self, other: Self) -> Self {
        Self {
            places: format!("{} and {}", self.places, other.places),
            err: EngineError::Other(format!("{}; {}", self.err, other.err)),
        }
    }
}

/// The store of the live Claude login, with Claude Code's own refresh lock on
/// it: only through this is a login replaced ([`AgentAccounts::lock_claude`]).
struct LockedClaude {
    store: ClaudeStore,
    _lock: zeron_harness::claude::refresh_lock::RefreshLock,
}

/// The live Claude credentials as they were read. With a warning, they are at
/// most the credentials file's, read in the Keychain's place.
type ClaudeRead = (Option<serde_json::Value>, Option<KeychainWarning>);

/// Why the Keychain, which holds an item or may, gave no Claude login.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
enum KeychainWarning {
    Unanswered,
    Denied,
    /// What it holds is no login anyone can read, as one that was cut off.
    Unparseable,
    /// Its item is under another user name, which Claude Code doesn't read
    /// and nothing here writes: with none of its own, this user's login is the
    /// credentials file's.
    OtherUser,
}

impl KeychainWarning {
    /// Whether there may be a login there that would be lost if it were
    /// replaced: then it isn't, and the user can let it be read. In the other
    /// cases nothing they could answer would help, so it may be.
    fn hides_login(self) -> bool {
        matches!(self, Self::Unanswered | Self::Denied)
    }
}

impl std::fmt::Display for KeychainWarning {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Unanswered => {
                "macOS Keychain didn't answer for the Claude Code login — refresh to try again."
            }
            Self::Denied => {
                "A Claude Code login exists, but macOS Keychain denied access to it — \
                 approve the prompt (choose “Always Allow”) and refresh to enable switching."
            }
            Self::Unparseable => {
                "The Claude Code Keychain entry could not be parsed. Switch account or sign in \
                 again to replace it."
            }
            Self::OtherUser => {
                "The Claude Code Keychain entry is under another user name. Switch account or \
                 sign in again to save one under yours."
            }
        })
    }
}

/// What [`AgentAccounts::replace_claude_login`] is to do. The caller says so: it
/// isn't told from whether the credentials hold a login, as a sign-out may be
/// made in the file where a login goes in the Keychain.
#[derive(Clone, Copy)]
enum ClaudeChange<'a> {
    /// These credentials go in the live login's place.
    SignIn(&'a serde_json::Value),
    /// The live login goes, and this is what stays of its credentials
    /// (`None`: there were none).
    SignOut(Option<&'a serde_json::Value>),
}

/// Where [`AgentAccounts::write_claude_credentials`] put a login.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClaudeCredsTarget {
    File,
    #[cfg(target_os = "macos")]
    Keychain,
}

/// The dirs to lock for the login in `sign_in`: it, and those of `others` that
/// are the same dir by another path (a bind mount's). An older CLI told of that
/// path locks beside it alone. No other: that one is another login's, and may
/// not be ours to write.
fn claude_lock_dirs<'a>(
    sign_in: &'a Path,
    others: impl IntoIterator<Item = &'a Path>,
) -> Vec<&'a Path> {
    let same = |dir: &&Path| zeron_harness::claude::refresh_lock::same_dir(sign_in, dir);
    std::iter::once(sign_in)
        .chain(others.into_iter().filter(same))
        .collect()
}

/// `dir` created (parents as needed) and itself made owner-only — 0700 on
/// Unix, an existing looser dir included. Sign-in homes hold whatever a CLI
/// writes there (fresh tokens, in modes the CLI picks), so the directory is
/// the boundary that keeps other local users out.
fn private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        if let Some(parent) = dir.parent() {
            std::fs::create_dir_all(parent)?;
        }
        match std::fs::DirBuilder::new().mode(0o700).create(dir) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists && dir.is_dir() => {}
            Err(err) => return Err(err),
        }
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
    }
    #[cfg(not(unix))]
    {
        std::fs::create_dir_all(dir)
    }
}

/// Claude Code's Keychain service name (2.1.x `CL()`): `Claude Code-credentials`,
/// suffixed with the first 8 hex of sha256(the dir its login is in, by the very
/// words that name it) where one is named — each such dir is its own login.
fn claude_keychain_service(named: Option<&str>) -> String {
    match named.filter(|dir| !dir.is_empty()) {
        None => "Claude Code-credentials".to_string(),
        Some(dir) => {
            let digest = Sha256::digest(dir.as_bytes());
            format!(
                "Claude Code-credentials-{}",
                &crate::repos::hex(&digest)[..8]
            )
        }
    }
}

// ── slot storage ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SlotProfile {
    email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    organization: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    plan: Option<String>,
    auth_kind: AgentAuthKind,
}

/// One saved login (`{slotId}.json`), same field surface as zeron's slot files.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Slot {
    id: String,
    harness: HarnessId,
    /// The provider-side identity the slot is keyed by (account uuid/email).
    account_key: String,
    profile: SlotProfile,
    /// Claude: the `.credentials.json`/Keychain payload. Codex: `auth.json`.
    credentials: serde_json::Value,
    /// Claude only: `{oauthAccount, userID}` merged into `~/.claude.json` on swap.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    claude_config: Option<serde_json::Value>,
    saved_at: i64,
    /// First time this account was saved — the STABLE sort key, so switching the
    /// active account (which re-snapshots and bumps `saved_at`) never reorders.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    created_at: Option<i64>,
    /// Agents that keep one login PER model provider in one store (OpenCode,
    /// Pi, Hermes): the store key this slot's `credentials` entry lives
    /// under (`openai`, `anthropic`, …). Swapping rewrites that entry only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    store_key: Option<String>,
}

/// A live detection result (before it's persisted into a slot).
#[derive(Debug, Clone)]
struct Detected {
    account_key: String,
    profile: SlotProfile,
    /// `None` ⇒ we know a login exists but couldn't read the secret.
    credentials: Option<serde_json::Value>,
    claude_config: Option<serde_json::Value>,
    /// See [`Slot::store_key`].
    store_key: Option<String>,
    /// `false` when the store carries no identity (Devin's bare API key):
    /// the profile is a placeholder, and a snapshot keeps whatever identity
    /// a usage probe already wrote into the slot.
    identity_known: bool,
}

impl Detected {
    /// A login whose store names who it is — the common case.
    fn known(account_key: String, profile: SlotProfile, credentials: serde_json::Value) -> Self {
        Self {
            account_key,
            profile,
            credentials: Some(credentials),
            claude_config: None,
            store_key: None,
            identity_known: true,
        }
    }

    fn keyed(mut self, store_key: &str) -> Self {
        self.store_key = Some(store_key.to_string());
        self
    }
}

// ── login flows ─────────────────────────────────────────────────────────────

/// Where a CAPTURED sign-in goes instead of this device: the Cloud credential
/// vault's upload ([`AgentAccounts::start_capture_login`]). Called with the
/// provider's credential blob — Codex's `auth.json`, Claude's `claudeAiOauth`
/// — and answers the user-facing reason on failure. `Fn`, not `FnOnce`: a
/// mistyped paste-code may retry the same flow.
pub type CaptureSink = Arc<
    dyn Fn(serde_json::Value) -> futures::future::BoxFuture<'static, Result<(), String>>
        + Send
        + Sync,
>;

enum LoginFlow {
    Claude {
        verifier: String,
        /// The OAuth `state`, random and separate from the PKCE verifier (a
        /// verifier in the authorize url would defeat PKCE).
        state: String,
        started_at: Instant,
        /// Capture-only: the redeemed tokens go here, never into a slot or
        /// this device's live Claude store.
        capture: Option<CaptureSink>,
    },
    /// A spawned login child polled to completion: `codex login` against a
    /// throwaway `CODEX_HOME`, the cursor shim's login mode minting into a
    /// throwaway store file, `grok login` against a throwaway `GROK_HOME`, or
    /// `hermes auth add` appending to Hermes' own pool.
    Spawned {
        harness: HarnessId,
        /// The login child; monitored (try_wait) + killable from cancel.
        child: Arc<Mutex<Option<zeron_harness::process::Child>>>,
        /// Throwaway dir, reclaimed on cancel/completion.
        home: PathBuf,
        /// What finishing looks like.
        completion: SpawnedCompletion,
        started_at: Instant,
        output: Arc<Mutex<String>>,
        /// `Some(code)` once the child exited (`None` code = killed by signal).
        exit: Arc<Mutex<Option<Option<i32>>>>,
        /// Finds the sign-in page in the child's output.
        scan_url: fn(&str) -> Option<String>,
        /// The device a remote login's callback is forwarded for.
        requester: Option<String>,
    },
    /// A sign-in the engine drives itself — Claude's and ChatGPT's loopback
    /// callbacks, GitHub's device code, Antigravity's and Devin's ACP
    /// `authenticate` — reporting the browser url and its outcome through
    /// `state`.
    Task {
        harness: HarnessId,
        started_at: Instant,
        state: Arc<Mutex<TaskLoginState>>,
        /// aborting drops the sign-in future, which kills its agent child.
        handle: tokio::task::JoinHandle<()>,
        /// A throwaway dir the sign-in writes into, reclaimed on cancel.
        home: Option<PathBuf>,
        /// A FIXED loopback port the sign-in holds (ChatGPT's 1455) — a new
        /// sign-in needing the same port supersedes this one.
        port: Option<u16>,
    },
}

/// How a [`LoginFlow::Spawned`] child signals success.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SpawnedCompletion {
    /// Its credential file appears under the throwaway home (`auth.json`);
    /// the child keeps running until then.
    CredentialFile,
    /// It exits 0 — the CLI saved the login into its own store (Hermes).
    ExitSuccess,
}

#[derive(Default)]
struct TaskLoginState {
    url: Option<String>,
    message: Option<String>,
    /// A device code it showed, said apart for the app to show plainly.
    code: Option<String>,
    /// The config root a caller named for it (a Muse sign-in at a node's
    /// own folder); `None` for a sign-in into the engine's own homes.
    target: Option<PathBuf>,
    outcome: Option<Result<(), String>>,
    /// The device a remote login's callback is forwarded for.
    requester: Option<String>,
}

impl LoginFlow {
    fn started_at(&self) -> Instant {
        match self {
            LoginFlow::Claude { started_at, .. }
            | LoginFlow::Spawned { started_at, .. }
            | LoginFlow::Task { started_at, .. } => *started_at,
        }
    }
}

// ── service ─────────────────────────────────────────────────────────────────

/// One live usage probe: rate-limit windows plus the plan label the provider
/// reported alongside them (Codex's usage endpoint carries a live `plan_type`,
/// which supersedes the login-time JWT claim — plan changes show up here
/// without a re-login). Claude's usage endpoint has no plan field.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UsageSnapshot {
    windows: Vec<AgentUsageWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    plan_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    codex_reset_credits: Option<CodexResetCredits>,
}

/// Why a usage probe produced no windows. Drives the backoff and the reason
/// the UI shows instead of a bare "Usage unavailable". Persisted with the
/// usage cache so a relaunch neither forgets a Retry-After nor the reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum ProbeError {
    /// 401/403 — the token was rejected; the ONLY status worth a refresh.
    #[serde(rename_all = "camelCase")]
    Unauthorized { status: u16 },
    /// 429 — `retry_after_secs` from the `Retry-After` header when sent.
    #[serde(rename_all = "camelCase")]
    RateLimited { retry_after_secs: Option<u64> },
    /// Any other non-2xx: 5xx outages, a 404 from a moved endpoint, ….
    #[serde(rename_all = "camelCase")]
    Http {
        status: u16,
        retry_after_secs: Option<u64>,
    },
    /// Never reached the provider (DNS/connect/TLS) or it didn't answer in time.
    Network { timeout: bool },
    /// A 2xx whose body didn't carry the windows we parse (schema drift).
    Schema,
    /// The slot holds nothing probeable.
    #[serde(rename_all = "camelCase")]
    NoCredentials { why: NoCredentials },
    /// The credentials name a server (issuer, API or portal url) outside the
    /// provider's known hosts: nothing was sent.
    UntrustedEndpoint,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum NoCredentials {
    /// Codex API-key mode: no ChatGPT rate windows exist.
    ApiKey,
    /// The slot has no access token / key at all.
    Missing,
    /// Cursor's minted key is past its expiry.
    KeyExpired,
    /// The provider behind this login has no usage view zeron can read
    /// (a Hermes API key for some other vendor, Pi's Copilot session).
    Unsupported,
}

impl ProbeError {
    /// Short machine class for logs.
    fn class(&self) -> &'static str {
        match self {
            ProbeError::Unauthorized { .. } => "unauthorized",
            ProbeError::RateLimited { .. } => "rate-limited",
            ProbeError::Http { status, .. } if *status >= 500 => "server-error",
            ProbeError::Http { .. } => "http-error",
            ProbeError::Network { timeout: true } => "timeout",
            ProbeError::Network { .. } => "network",
            ProbeError::Schema => "schema",
            ProbeError::NoCredentials { .. } => "no-credentials",
            ProbeError::UntrustedEndpoint => "untrusted-endpoint",
        }
    }

    fn status(&self) -> Option<u16> {
        match self {
            ProbeError::Unauthorized { status } | ProbeError::Http { status, .. } => Some(*status),
            ProbeError::RateLimited { .. } => Some(429),
            _ => None,
        }
    }

    /// How long to leave the provider alone after this failure. A server-sent
    /// Retry-After wins (clamped so a bogus value can't stall usage for a
    /// day, nor a 0 turn into hammering).
    fn backoff(&self) -> Duration {
        const MIN: u64 = 30;
        match self {
            ProbeError::RateLimited { retry_after_secs } => {
                Duration::from_secs(retry_after_secs.unwrap_or(5 * 60).clamp(MIN, 60 * 60))
            }
            ProbeError::Http {
                status,
                retry_after_secs,
            } if *status >= 500 => {
                Duration::from_secs(retry_after_secs.unwrap_or(60).clamp(MIN, 30 * 60))
            }
            // 404/400…: the request itself is wrong — retrying soon won't help.
            ProbeError::Http { .. } | ProbeError::Schema => Duration::from_secs(15 * 60),
            ProbeError::Network { .. } => Duration::from_secs(MIN),
            // Lifted early when the slot's credentials change (re-login, the
            // CLI refreshing its token) — see `UsageEntry::probe_due`.
            ProbeError::Unauthorized { .. }
            | ProbeError::NoCredentials { .. }
            | ProbeError::UntrustedEndpoint => Duration::from_secs(10 * 60),
        }
    }
}

/// Per-account usage state, persisted to `agent-accounts/usage-cache.json`
/// so the first list after launch paints the last known windows instantly.
/// All times are epoch millis (they must survive a restart).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UsageEntry {
    /// The last SUCCESSFUL probe — kept through later failures (a 429 must
    /// not blank meters that were right a minute ago).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    usage: Option<UsageSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fetched_at: Option<i64>,
    /// The last probe's failure; cleared by the next success.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<ProbeError>,
    /// Last probe attempt, success or failure.
    #[serde(default)]
    checked_at: i64,
    /// No probe before this (Retry-After / backoff).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retry_at: Option<i64>,
    /// Fingerprint of the credentials the last failure was against.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    credentials: Option<String>,
}

impl UsageEntry {
    /// Whether a forced list should probe this account now.
    fn probe_due(&self, credentials: &str, now: i64) -> bool {
        if now - self.checked_at < FORCED_MIN_INTERVAL.as_millis() as i64 {
            return false;
        }
        match (self.retry_at, &self.error) {
            (Some(at), Some(error)) if now < at => {
                // A token rejection (or a credential-less slot) is about THAT
                // credential: new credentials deserve a probe right away. A
                // rate limit or outage is not, so it holds regardless.
                matches!(
                    error,
                    ProbeError::Unauthorized { .. }
                        | ProbeError::NoCredentials { .. }
                        | ProbeError::UntrustedEndpoint
                ) && self.credentials.as_deref() != Some(credentials)
            }
            _ => true,
        }
    }

    fn record(&mut self, result: Result<UsageSnapshot, ProbeError>, credentials: String, now: i64) {
        self.checked_at = now;
        match result {
            Ok(usage) => {
                self.usage = Some(usage);
                self.fetched_at = Some(now);
                self.error = None;
                self.retry_at = None;
                self.credentials = None;
            }
            Err(error) => {
                self.retry_at = Some(now + error.backoff().as_millis() as i64);
                self.error = Some(error);
                self.credentials = Some(credentials);
            }
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct UsageCacheFile {
    #[serde(default)]
    entries: HashMap<String, UsageEntry>,
}

/// Network knobs — the real provider endpoints in production, a local mock
/// in tests. `allow_slot_refresh = false` keeps a probe strictly read-only
/// (the live diagnosis harness must never rotate a real refresh token).
#[derive(Debug, Clone)]
struct ProbeEndpoints {
    claude_usage: String,
    claude_token: String,
    /// Where the loopback login redeems its code (and reads the profile).
    claude_loopback_token: String,
    claude_profile: String,
    codex_usage: String,
    codex_reset_credits: String,
    codex_consume_reset: String,
    /// Grok's billing view (`/v1/billing?format=credits`).
    grok_usage: String,
    /// GitHub's REST root (`/user`, `/copilot_internal/user`).
    github_api: String,
    /// GitHub's OAuth root (`/login/device/code`, `/login/oauth/access_token`).
    github_login: String,
    /// A Copilot session's API root (`/models`): `None` in production, where
    /// it's read from the session token itself.
    copilot_api: Option<String>,
    /// Where API keys are checked: `None` in production (each provider's
    /// own host, `api_keys::key_check`), a mock in tests.
    api_key_check: Option<String>,
    /// OpenAI's OAuth root (`/oauth/authorize`, `/oauth/token`).
    openai_auth: String,
    /// The ChatGPT sign-in's loopback port — FIXED at 1455 by the client
    /// registration; tests bind any free port (0).
    openai_port: u16,
    /// The Nous portal (`/api/oauth/account`).
    nous_portal: String,
    allow_slot_refresh: bool,
    /// Test seam: admit `http://127.0.0.1` for credential-DEFINED endpoints
    /// (Grok issuer, Devin server, …) so mock servers can stand in. Always
    /// `false` in production — see [`stores::trusted_base`].
    allow_loopback_http: bool,
}

impl Default for ProbeEndpoints {
    fn default() -> Self {
        Self {
            claude_usage: CLAUDE_USAGE_URL.into(),
            claude_token: CLAUDE_TOKEN_URL.into(),
            claude_loopback_token: CLAUDE_LOOPBACK_TOKEN_URL.into(),
            claude_profile: CLAUDE_PROFILE_URL.into(),
            codex_usage: CODEX_USAGE_URL.into(),
            codex_reset_credits: CODEX_RESET_CREDITS_URL.into(),
            codex_consume_reset: CODEX_CONSUME_RESET_URL.into(),
            grok_usage: usage::GROK_USAGE_URL.into(),
            github_api: "https://api.github.com".into(),
            github_login: "https://github.com".into(),
            copilot_api: None,
            api_key_check: None,
            openai_auth: oauth::OPENAI_AUTH.into(),
            openai_port: oauth::OPENAI_LOOPBACK_PORT,
            nous_portal: usage::NOUS_PORTAL.into(),
            allow_slot_refresh: true,
            allow_loopback_http: false,
        }
    }
}

/// The live Claude credential read, cached briefly per identity (see
/// [`AgentAccounts::read_claude_credentials_cached`]).
struct CachedClaudeCredentials {
    store: ClaudeStore,
    account_key: String,
    read: ClaudeRead,
    at: Instant,
}

/// How many logins a [`SkippedClaudeLogin`] has beside its first.
const MAX_EXTRA_SKIPPED_CLAUDE_HASHES: usize = 31;

/// A live Claude login that wasn't saved, as it is another slot's than the one
/// its identity names ([`AgentAccounts::snapshot_detected`]). Kept, on disk
/// too, for once that slot is gone or has a newer login: nothing else then
/// tells whose this one is. Never the token itself.
///
/// Several, where more slots' logins went while it couldn't be told which of
/// them is live, or comes to be ([`AgentAccounts::skip_replaced_claude_login`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SkippedClaudeLogin {
    /// The slot it isn't to be saved in.
    slot: String,
    /// The first one, which may have been seen live: never dropped for another.
    refresh_sha256: String,
    /// Those after it, oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    extra_refresh_sha256: Vec<String>,
}

impl SkippedClaudeLogin {
    fn new(slot: &str, refresh_token: &str) -> Self {
        Self {
            slot: slot.to_owned(),
            refresh_sha256: Self::hash(refresh_token),
            extra_refresh_sha256: Vec::new(),
        }
    }

    fn hash(refresh_token: &str) -> String {
        crate::repos::hex(&Sha256::digest(refresh_token.as_bytes()))
    }

    fn has(&self, refresh_sha256: &str) -> bool {
        self.refresh_sha256 == refresh_sha256
            || self
                .extra_refresh_sha256
                .iter()
                .any(|extra| extra == refresh_sha256)
    }

    /// Whether the login of `refresh_token` isn't to be saved in `slot`.
    fn matches(&self, slot: &str, refresh_token: &str) -> bool {
        self.slot == slot && self.has(&Self::hash(refresh_token))
    }

    /// Have the login of `refresh_token` too, in place of the oldest but the
    /// first where there are too many.
    fn add_refresh(&mut self, refresh_token: &str) {
        let added = Self::hash(refresh_token);
        if self.has(&added) {
            return;
        }
        while self.extra_refresh_sha256.len() >= MAX_EXTRA_SKIPPED_CLAUDE_HASHES {
            self.extra_refresh_sha256.remove(0);
        }
        self.extra_refresh_sha256.push(added);
    }
}

struct Inner {
    config: AgentAccountsConfig,
    http: reqwest::Client,
    endpoints: ProbeEndpoints,
    /// Serializes operations that inspect and then mutate live credential
    /// stores and slots. Without this, a concurrent list can snapshot stale
    /// credentials over a freshly signed-in slot, or a switch can race a
    /// removal and cause the wrong live account to be signed out.
    ops: tokio::sync::Mutex<()>,
    flows: Mutex<HashMap<String, LoginFlow>>,
    /// `"{harness}:{accountKey}"` → usage state; mirrored to disk.
    usage: Mutex<HashMap<String, UsageEntry>>,
    /// Accounts with a usage probe in flight — overlapping forced lists (the
    /// page's paint-then-refresh, two open windows) share one probe.
    inflight_probes: Mutex<std::collections::HashSet<String>>,
    /// Slots with a token refresh in flight — a second refresh of the same
    /// (commonly single-use) refresh token would revoke the family.
    inflight_refreshes: Mutex<std::collections::HashSet<String>>,
    claude_credentials: Mutex<Option<CachedClaudeCredentials>>,
    /// Mirrored to disk.
    skipped_claude: Mutex<Option<SkippedClaudeLogin>>,
    /// Callback ports of logins run for another device (see module docs).
    callback_routes: zeron_preview::login::CallbackRoutes,
    /// Who an opaque live token belongs to (Pi's Claude login, a Copilot
    /// token), by token fingerprint — one profile call per token, not per
    /// list; a failed lookup waits [`IDENTITY_RETRY`] before the next. See
    /// [`stores`].
    identities: Mutex<HashMap<String, IdentityLookup>>,
    /// Test seam: fixed CLI binaries per agent instead of PATH resolution.
    cli_overrides: Mutex<HashMap<HarnessId, PathBuf>>,
    /// OpenCode 2.x's own logins as its command last listed them, and when
    /// ([`opencode_own`]).
    opencode_logins: Mutex<Option<(Instant, Vec<opencode_own::OwnLogin>)>>,
    /// The last snapshot a list, switch or removal made, for whoever follows
    /// them (plugins' usage and account events). Never holds a credential.
    snapshots: tokio::sync::watch::Sender<Option<AgentAccountsSnapshot>>,
    /// Chats pinned to an account of their own; mirrored to disk (see
    /// [`pins`]).
    pins: Mutex<pins::PinState>,
    /// Asked for a chat's account at its first run (a plugin's
    /// `run.preparing`).
    pin_hook: Mutex<Option<PinHook>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Releases single-flight markers on drop. RPC handlers are aborted when the
/// client cancels or disconnects, so a marker removed only after the await
/// would stay forever — and that account would never probe (or refresh)
/// again until restart.
struct InflightGuard<'a> {
    set: &'a Mutex<std::collections::HashSet<String>>,
    keys: Vec<String>,
}

impl Drop for InflightGuard<'_> {
    fn drop(&mut self) {
        let mut set = lock(self.set);
        for key in &self.keys {
            set.remove(key);
        }
    }
}

#[derive(Clone)]
pub struct AgentAccounts {
    inner: Arc<Inner>,
}

impl AgentAccounts {
    pub fn new(config: AgentAccountsConfig) -> Self {
        Self::with_endpoints(config, ProbeEndpoints::default(), Default::default())
    }

    /// [`Self::new`], publishing remote logins' callback ports to `routes`
    /// (the engine's P2P service, which serves them to the requester).
    pub fn with_callback_routes(
        config: AgentAccountsConfig,
        routes: zeron_preview::login::CallbackRoutes,
    ) -> Self {
        Self::with_endpoints(config, ProbeEndpoints::default(), routes)
    }

    fn with_endpoints(
        config: AgentAccountsConfig,
        endpoints: ProbeEndpoints,
        callback_routes: zeron_preview::login::CallbackRoutes,
    ) -> Self {
        // Startup sweep: a previous process that crashed mid-login leaves
        // `.login-<uuid>` throwaway CODEX_HOME dirs — each may hold live OAuth
        // tokens — with no owner to clean them. Reclaim them at boot.
        let root = config.root_dir();
        // A root from an older build may be group/world-readable: tighten it.
        if root.is_dir()
            && let Err(err) = private_dir(&root)
        {
            tracing::warn!(error = %err, "could not make the agent-accounts dir private");
        }
        if let Ok(entries) = std::fs::read_dir(&root) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with(".login-") {
                    let _ = std::fs::remove_dir_all(entry.path());
                }
            }
        }
        let pins = pins::PinState::load(&config.root_dir().join(pins::PINS_FILE));
        let http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        // Last known usage from the previous run — a missing or torn file is
        // just a cold cache.
        let usage = std::fs::read_to_string(config.usage_cache_file())
            .ok()
            .and_then(|raw| serde_json::from_str::<UsageCacheFile>(&raw).ok())
            .map(|file| file.entries)
            .unwrap_or_default();
        let skipped_claude = std::fs::read_to_string(config.skipped_claude_file())
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok());
        Self {
            inner: Arc::new(Inner {
                config,
                http,
                endpoints,
                ops: tokio::sync::Mutex::new(()),
                flows: Mutex::new(HashMap::new()),
                usage: Mutex::new(usage),
                inflight_probes: Mutex::new(std::collections::HashSet::new()),
                inflight_refreshes: Mutex::new(std::collections::HashSet::new()),
                claude_credentials: Mutex::new(None),
                skipped_claude: Mutex::new(skipped_claude),
                callback_routes,
                identities: Mutex::new(HashMap::new()),
                cli_overrides: Mutex::new(HashMap::new()),
                opencode_logins: Mutex::new(None),
                snapshots: tokio::sync::watch::channel(None).0,
                pins: Mutex::new(pins),
                pin_hook: Mutex::new(None),
            }),
        }
    }

    /// Each snapshot as lists, switches and removals make them (from
    /// Settings, the composer's usage ring, a plugin): the current one at
    /// once, then every change.
    pub fn watch_snapshots(&self) -> tokio::sync::watch::Receiver<Option<AgentAccountsSnapshot>> {
        self.inner.snapshots.subscribe()
    }

    fn published(
        &self,
        result: Result<AgentAccountsSnapshot, EngineError>,
    ) -> Result<AgentAccountsSnapshot, EngineError> {
        // (A live login is saved again at each list: when isn't a change.)
        fn unstamped(s: &AgentAccountsSnapshot) -> AgentAccountsSnapshot {
            let mut s = s.clone();
            for a in &mut s.accounts {
                a.saved_at = None;
            }
            s
        }
        if let Ok(snapshot) = &result {
            self.inner.snapshots.send_if_modified(|last| {
                let changed = last.as_ref().map(unstamped) != Some(unstamped(snapshot));
                if changed {
                    *last = Some(snapshot.clone());
                }
                changed
            });
        }
        result
    }

    /// Test seam: run `harness`'s sign-in with the CLI at `path` instead of
    /// the one PATH resolution finds.
    #[doc(hidden)]
    pub fn override_cli(&self, harness: HarnessId, path: impl Into<PathBuf>) {
        lock(&self.inner.cli_overrides).insert(harness, path.into());
    }

    /// The ACP harness for `harness`'s CLI, honouring [`Self::override_cli`].
    fn acp_harness(&self, harness: HarnessId) -> Option<zeron_harness::AcpHarness> {
        let acp = match harness {
            HarnessId::Grok => zeron_harness::AcpHarness::grok(),
            HarnessId::Devin => zeron_harness::AcpHarness::devin(),
            HarnessId::Hermes => zeron_harness::AcpHarness::hermes(),
            HarnessId::Antigravity => zeron_harness::AcpHarness::antigravity(),
            _ => return None,
        };
        Some(match lock(&self.inner.cli_overrides).get(&harness) {
            Some(path) => acp.with_executable(path.clone()),
            None => acp,
        })
    }

    // ── list ────────────────────────────────────────────────────────────────

    /// Detect the CLIs, auto-snapshot the live logins, and assemble the view.
    ///
    /// Usage is stale-while-revalidate: every list serves each account's last
    /// good probe (memory, seeded from disk) with its fetch time, so a plain
    /// list is offline-fast. `force_usage` additionally re-probes — all
    /// accounts concurrently — skipping any still inside a Retry-After /
    /// backoff window or probed in the last [`FORCED_MIN_INTERVAL`].
    pub async fn list(&self, force_usage: bool) -> Result<AgentAccountsSnapshot, EngineError> {
        let _ops = self.inner.ops.lock().await;
        let listed = self.list_locked(force_usage).await;
        self.published(listed)
    }

    /// Caller holds [`Inner::ops`].
    async fn list_locked(&self, force_usage: bool) -> Result<AgentAccountsSnapshot, EngineError> {
        self.list_locked_of(force_usage, None).await
    }

    /// [`Self::list_locked`] by a caller that has locked `claude`, if any:
    /// Claude's login is read there, wherever the settings now say it is.
    async fn list_locked_of(
        &self,
        force_usage: bool,
        claude: Option<&ClaudeStore>,
    ) -> Result<AgentAccountsSnapshot, EngineError> {
        let mut warnings: Vec<AgentAccountWarning> = Vec::new();
        // Per agent, the live logins' account keys — one for single-login
        // agents, one per model provider for OpenCode / Pi.
        let mut active_keys: HashMap<HarnessId, std::collections::HashSet<String>> = HashMap::new();
        // Live logins listed where they have no slot: credentials unreadable
        // (Keychain denied), a Claude login that is another saved slot's (or
        // was), or identity unresolvable (an opaque token whose profile call
        // failed). Active, never switchable.
        let mut unreadable: Vec<(HarnessId, Detected)> = Vec::new();
        let mut live = |harness: HarnessId, detected: &Detected| {
            active_keys
                .entry(harness)
                .or_default()
                .insert(detected.account_key.clone());
        };

        let (claude, claude_warning) = self.detect_claude(claude).await;
        if let Some(message) = claude_warning {
            warnings.push(AgentAccountWarning {
                harness: HarnessId::ClaudeCode,
                message,
            });
        }
        if let Some(detected) = claude {
            live(HarnessId::ClaudeCode, &detected);
            self.snapshot_detected(HarnessId::ClaudeCode, &detected)?;
            // Listed by this where it has no slot: there was nothing to save,
            // or it is another account's login (`snapshot_detected`).
            unreadable.push((HarnessId::ClaudeCode, detected));
        }
        self.migrate_codex_slot_keys()?;
        if let Some(detected) = self.detect_codex() {
            live(HarnessId::Codex, &detected);
            self.snapshot_detected(HarnessId::Codex, &detected)?;
        }
        if let Some(detected) = self.detect_cursor() {
            live(HarnessId::Cursor, &detected);
            self.snapshot_detected(HarnessId::Cursor, &detected)?;
            // The SDK's minted keys expire (90-day default) — an expired live
            // key fails every run with an auth error, so say so up front.
            if !self.cursor_live_usable() {
                warnings.push(AgentAccountWarning {
                    harness: HarnessId::Cursor,
                    message: "The connected Cursor login's API key has expired — connect again."
                        .into(),
                });
            }
        }
        let mut detected_more: Vec<(HarnessId, Detected)> = Vec::new();
        detected_more.extend(self.detect_grok().map(|d| (HarnessId::Grok, d)));
        detected_more.extend(self.detect_devin().map(|d| (HarnessId::Devin, d)));
        // OpenCode 2.x reads no `auth.json`: what it holds is not in use, and
        // its logins are read from OpenCode itself below.
        let opencode_own = self.opencode_keeps_its_own_store();
        for harness in [HarnessId::Opencode, HarnessId::Pi] {
            if harness == HarnessId::Opencode && opencode_own {
                continue;
            }
            let (resolved, unresolved) = self.detect_keyed(harness).await;
            detected_more.extend(resolved.into_iter().map(|d| (harness, d)));
            for detected in unresolved {
                live(harness, &detected);
                unreadable.push((harness, detected));
            }
        }
        for (harness, detected) in &detected_more {
            live(*harness, detected);
            self.snapshot_detected(*harness, detected)?;
        }
        if opencode_own {
            warnings.push(AgentAccountWarning {
                harness: HarnessId::Opencode,
                message: "This OpenCode keeps its logins in its own database: they're listed \
                          from it, and switched or added with `opencode auth switch` / \
                          `opencode auth login`."
                    .into(),
            });
        }
        if let Some(message) = stores::opencode_env_warning() {
            warnings.push(AgentAccountWarning {
                harness: HarnessId::Opencode,
                message,
            });
        }
        let antigravity = self.detect_antigravity().await;

        // Stable presentation order: provider, then slot creation order (never
        // active-first — switching must not reshuffle the cards). Hermes'
        // rows are its own credential pool, read live (never copied).
        let mut providers: Vec<(HarnessId, Vec<Slot>)> = [
            HarnessId::ClaudeCode,
            HarnessId::Codex,
            HarnessId::Cursor,
            HarnessId::Grok,
            HarnessId::Devin,
            HarnessId::Opencode,
            HarnessId::Pi,
            HarnessId::Muse,
        ]
        .into_iter()
        .map(|harness| (harness, self.read_slots(harness)))
        .collect();
        // Muse: the zeron-kept account runs use (none: Muse's own login).
        if let Some(slot) = self.muse_active() {
            active_keys
                .entry(HarnessId::Muse)
                .or_default()
                .insert(slot.account_key);
        }
        let (hermes, hermes_active) = self.hermes_slots();
        active_keys.insert(HarnessId::Hermes, hermes_active);
        providers.push((HarnessId::Hermes, hermes));
        // OpenCode 2.x: its own logins, read live (never saved as slots).
        if opencode_own {
            let (slots, active) = match self.opencode_own_logins().await {
                Ok(logins) => opencode_own::own_slots(&logins),
                Err(why) => {
                    warnings.push(AgentAccountWarning {
                        harness: HarnessId::Opencode,
                        message: format!("OpenCode's logins could not be read: {why}"),
                    });
                    Default::default()
                }
            };
            active_keys.insert(HarnessId::Opencode, active);
            if let Some((_, rows)) = providers.iter_mut().find(|(harness, _)| *harness == HarnessId::Opencode) {
                *rows = slots;
            }
        }
        // Rows of a store the agent keeps itself: not switched or saved here.
        let own_store = |harness: HarnessId| harness == HarnessId::Hermes || (harness == HarnessId::Opencode && opencode_own);
        if force_usage {
            let targets: Vec<(HarnessId, &Slot, bool)> = providers
                .iter()
                // zeron holds no token of OpenCode 2.x's own logins to probe with.
                .filter(|(harness, _)| !(*harness == HarnessId::Opencode && opencode_own))
                .flat_map(|(harness, slots)| {
                    let active = active_keys.get(harness);
                    slots.iter().map(move |slot| {
                        (
                            *harness,
                            slot,
                            active.is_some_and(|keys| keys.contains(&slot.account_key)),
                        )
                    })
                })
                .collect();
            self.refresh_usage(&targets).await;
            // A probe can teach a slot who it is (Devin's key file names no
            // one): show that in this very list.
            for (harness, slots) in providers.iter_mut() {
                if *harness == HarnessId::Devin {
                    *slots = self.read_slots(*harness);
                }
            }
        }
        let now = now_ms();
        let usage = lock(&self.inner.usage).clone();
        let mut accounts: Vec<AgentAccount> = Vec::new();
        for (harness, slots) in &providers {
            let harness = *harness;
            let active_set = active_keys.get(&harness);
            for slot in slots {
                let active = active_set.is_some_and(|keys| keys.contains(&slot.account_key));
                let entry = usage.get(&usage_key(harness, &slot.account_key));
                let snapshot = entry.and_then(|entry| entry.usage.as_ref());
                accounts.push(AgentAccount {
                    id: slot.id.clone(),
                    harness,
                    email: Some(slot.profile.email.clone()),
                    // A live plan from the usage probe (Codex `plan_type`)
                    // supersedes the login-time snapshot; fall back to the
                    // snapshot when no probe has succeeded yet.
                    plan_label: snapshot
                        .and_then(|usage| usage.plan_label.clone())
                        .or_else(|| slot.profile.plan.clone()),
                    active,
                    usage_windows: snapshot
                        .map(|usage| usage.windows.clone())
                        .unwrap_or_default(),
                    codex_reset_credits: snapshot
                        .and_then(|usage| usage.codex_reset_credits.clone()),
                    usage_fetched_at: entry.and_then(|entry| entry.fetched_at),
                    usage_error: entry.and_then(|entry| {
                        usage_error_message(
                            harness,
                            slot.store_key.as_deref(),
                            active,
                            entry.error.as_ref()?,
                            entry,
                            now,
                        )
                    }),
                    display_name: slot.profile.display_name.clone(),
                    organization: slot.profile.organization.clone(),
                    auth_kind: Some(slot.profile.auth_kind),
                    // Hermes' pool is Hermes' to order, OpenCode 2.x's logins
                    // OpenCode's (see module docs). Nor is a Claude slot an
                    // older version saved without a login one to switch to.
                    switchable: !own_store(harness)
                        && (harness != HarnessId::ClaudeCode
                            || has_claude_login(&slot.credentials)),
                    saved_at: (!own_store(harness)).then_some(slot.saved_at),
                    provider: provider_group(harness, slot.store_key.as_deref()),
                });
            }
            // A live login whose credentials we couldn't read, or whose are
            // another saved Claude slot's, may have no slot — still show it
            // (active, but not re-activatable until it has one).
            for (_, u) in unreadable.iter().filter(|(h, _)| *h == harness) {
                if slots.iter().any(|s| s.account_key == u.account_key) {
                    continue;
                }
                accounts.push(AgentAccount {
                    id: slot_id_for(harness, &u.account_key),
                    harness,
                    email: Some(u.profile.email.clone()),
                    plan_label: u.profile.plan.clone(),
                    active: true,
                    usage_windows: Vec::new(),
                    codex_reset_credits: None,
                    usage_fetched_at: None,
                    usage_error: None,
                    display_name: u.profile.display_name.clone(),
                    organization: u.profile.organization.clone(),
                    auth_kind: Some(u.profile.auth_kind),
                    switchable: false,
                    saved_at: None,
                    provider: provider_group(harness, u.store_key.as_deref()),
                });
            }
        }
        // Antigravity keeps exactly one login whose token zeron never reads:
        // one active, unswitchable row, and no usage (it has no quota view).
        if let Some(login) = antigravity {
            accounts.push(login.account());
        }
        Ok(AgentAccountsSnapshot { accounts, warnings })
    }

    // ── swap ────────────────────────────────────────────────────────────────

    /// Swap the CLI's live login to a saved slot. Detection runs first, so the
    /// CURRENT login is snapshotted into its slot before being overwritten (the
    /// claude-swap trick — a swap never strands the session it replaces).
    ///
    /// Refused for Hermes (and by [`Self::forget`]): Hermes owns its
    /// credential pool and rotates through it itself — a running Hermes
    /// would write its own order back over any change — so zeron keeps it
    /// read-only (see [`stores`]).
    pub async fn activate(
        &self,
        harness: HarnessId,
        account_id: &str,
    ) -> Result<AgentAccountsSnapshot, EngineError> {
        let activated = self.activate_unpublished(harness, account_id).await;
        self.published(activated)
    }

    async fn activate_unpublished(
        &self,
        harness: HarnessId,
        account_id: &str,
    ) -> Result<AgentAccountsSnapshot, EngineError> {
        if harness == HarnessId::Hermes {
            return Err(EngineError::Other(
                "Hermes picks from its own credential pool — Pill doesn't reorder it. Use \
                 `hermes auth` to manage it."
                    .into(),
            ));
        }
        if harness == HarnessId::Opencode && self.opencode_keeps_its_own_store() {
            return Err(EngineError::Other(
                "This OpenCode keeps its logins in its own database — switch them with \
                 `opencode auth switch`."
                    .into(),
            ));
        }
        let _ops = self.inner.ops.lock().await;
        // Claude: no CLI may be mid-refresh from here until the swap is
        // written — its rotated pair would be dropped, leaving the old
        // account's slot (snapshotted next) with a spent refresh token.
        let claude = match harness {
            HarnessId::ClaudeCode => Some(self.lock_claude().await?),
            _ => None,
        };
        self.activate_locked(harness, account_id, claude.as_ref())
            .await
    }

    /// Caller holds [`Inner::ops`], and `claude` for Claude Code. The login
    /// saved first, compared and replaced is that store's throughout.
    async fn activate_locked(
        &self,
        harness: HarnessId,
        account_id: &str,
        claude: Option<&LockedClaude>,
    ) -> Result<AgentAccountsSnapshot, EngineError> {
        let store = claude.map(|claude| &claude.store);
        // The pre-swap snapshot must hold the CURRENT tokens (the CLI may have
        // rotated its refresh token seconds ago) — never a cached read.
        *lock(&self.inner.claude_credentials) = None;
        self.list_locked_of(false, store).await?;
        let slot = self
            .read_slots(harness)
            .into_iter()
            .find(|s| s.id == account_id)
            .ok_or_else(|| {
                EngineError::Other(
                    "That saved login no longer exists — refresh and try again.".into(),
                )
            })?;
        match harness {
            HarnessId::ClaudeCode => {
                let claude = claude.expect("locked by the caller for Claude Code");
                let slot = self.revive_claude_slot(slot, &claude.store).await?;
                self.activate_claude(&slot, claude).await?
            }
            HarnessId::Codex => self.activate_codex(&slot)?,
            HarnessId::Cursor => self.write_cursor_auth(&slot.credentials)?,
            HarnessId::Grok => {
                self.write_grok_entry(slot.store_key.as_deref(), &slot.credentials)?
            }
            HarnessId::Devin => self.write_devin_credentials(&slot.credentials)?,
            // Nothing is swapped: runs are pointed at this account's root.
            HarnessId::Muse => self.set_muse_active(Some(&slot.id))?,
            HarnessId::Opencode | HarnessId::Pi => {
                let key = slot.store_key.as_deref().ok_or_else(|| {
                    EngineError::Other("That saved login names no provider.".into())
                })?;
                self.swap_keyed(harness, key, &slot).await?;
            }
            other => {
                return Err(EngineError::Other(format!(
                    "agent accounts are not supported for {other:?}"
                )));
            }
        }
        *lock(&self.inner.claude_credentials) = None;
        self.list_locked_of(false, store).await
    }

    /// Point OpenCode's / Pi's entry for `key` at `slot`'s login, under the
    /// agent's own lock (Pi's is the one it refreshes under). The login in
    /// use is identified first and saved into its slot with the tokens it
    /// has NOW — the agent may have refreshed it since the last list, and
    /// Claude's and ChatGPT's refresh tokens are single-use. If it can't be
    /// identified (its profile call rate limited), or it changes between
    /// that and the lock, the switch is refused rather than overwrite a
    /// login no slot holds.
    async fn swap_keyed(&self, harness: HarnessId, key: &str, slot: &Slot) -> Result<(), EngineError> {
        let live = match self.detect_keyed_entry(harness, key).await {
            None => None,
            Some(Some(detected)) => Some(detected),
            Some(None) => {
                return Err(EngineError::Other(
                    "Couldn't confirm the login in use — try again in a moment.".into(),
                ));
            }
        };
        if let Some(detected) = &live
            && detected.account_key != slot.account_key
        {
            self.snapshot_detected(harness, detected)?;
        }
        let saved = live.as_ref().and_then(|d| d.credentials.clone());
        self.swap_keyed_entry(harness, key, &slot.credentials, &mut |old| {
            if old.cloned() == saved {
                Ok(())
            } else {
                Err(EngineError::Other(
                    "The login in use just changed — try again in a moment.".into(),
                ))
            }
        })
    }

    /// The live Claude login's store, with Claude Code's own refresh lock on it
    /// (see [`zeron_harness::claude::refresh_lock`]), held while the login is
    /// read and replaced.
    ///
    /// Only that store's: a CLI told of another folder has another login there,
    /// but where it is the same folder by another path ([`claude_lock_dirs`]).
    /// Where the folder can't be written there is no lock, and nothing is
    /// replaced: neither would its credentials file be, and a Keychain entry,
    /// which could, would be replaced under a CLI that may be renewing it.
    async fn lock_claude(&self) -> Result<LockedClaude, EngineError> {
        use zeron_harness::claude::refresh_lock::{RefreshLock, is_unwritable};
        let config = &self.inner.config;
        let store = config.claude_store();
        // Never this machine's own for a config of a test's.
        let default = config
            .claude_sign_in_dir
            .is_none()
            .then(|| home_dir().join(".claude"));
        let others = [Some(&config.claude_config_dir), default.as_ref()];
        let others = others.into_iter().flatten().map(PathBuf::as_path);
        let dirs = claude_lock_dirs(&store.sign_in_dir, others);
        match RefreshLock::acquire_all(&dirs, CLAUDE_REFRESH_LOCK_WAIT).await {
            Ok(lock) => Ok(LockedClaude { store, _lock: lock }),
            Err(err) => Err(EngineError::Other(match err.kind() {
                std::io::ErrorKind::WouldBlock => {
                    "Claude Code is still saving a refreshed login — try again in a moment.".into()
                }
                _ if is_unwritable(&err) => format!(
                    "Claude Code keeps its login in {}, where Pill isn't allowed to write, so \
                     its account can't be changed here. Make that folder writable, or have \
                     whoever manages this machine's Claude Code settings do it, then try again. \
                     ({err})",
                    store.sign_in_dir.display()
                ),
                _ => format!("Couldn't lock Claude Code's login: {err}"),
            })),
        }
    }

    /// A saved Claude login about to become live, checked first. Its access
    /// token expired (or never said when): refresh it here — zeron is the
    /// only holder of a slot that isn't live — so a spent refresh token is
    /// refused with a way out instead of installed, where the CLI's
    /// `invalid_grant` would wipe it: the user signed out of everything.
    /// A refresh that merely failed (offline, 5xx) still switches: the CLI
    /// refreshes on its own once it can. `live` is the store it goes to.
    async fn revive_claude_slot(
        &self,
        slot: Slot,
        live: &ClaudeStore,
    ) -> Result<Slot, EngineError> {
        let fresh_for = slot
            .credentials
            .get("claudeAiOauth")
            .and_then(|oauth| oauth.get("expiresAt"))
            .and_then(|v| v.as_i64())
            .filter(|ms| *ms > 0)
            .map(|ms| ms - now_ms());
        if fresh_for.is_some_and(|ms| ms > 5 * 60_000)
            || live.account_key().as_deref() == Some(slot.account_key.as_str())
        {
            return Ok(slot);
        }
        match self.refresh_claude_slot(&slot).await {
            Ok(Some(_)) => Ok(self
                .read_slot(HarnessId::ClaudeCode, &slot.id)
                .unwrap_or(slot)),
            Err(ProbeError::Unauthorized { .. }) => Err(EngineError::Other(format!(
                "The saved Claude login for {} has expired. Sign in to it again with Add \
                 account, then switch.",
                slot.profile.email
            ))),
            Ok(None) | Err(_) => Ok(slot),
        }
    }

    async fn activate_claude(&self, slot: &Slot, claude: &LockedClaude) -> Result<(), EngineError> {
        // It would sign Claude Code out under this account's name, and take
        // the live MCP logins with it.
        if !has_claude_login(&slot.credentials) {
            return Err(EngineError::Other(format!(
                "Pill has no saved Claude login for {}. Sign in to it again with Add account, \
                 then switch.",
                slot.profile.email
            )));
        }
        // Slot owns the account login; live owns MCP/plugin OAuth that lives in
        // the same blob. A wholesale replace would restore stale (or empty)
        // mcpOAuth from the target snapshot and force every MCP to re-auth.
        let was = self.read_claude_credentials(&claude.store).await;
        // Nor from a file read in the Keychain's place: what it holds may be
        // stale, and would be written over what the Keychain didn't show. With
        // another user name's item alone there, the file is the live one.
        let live = match was.1 {
            None | Some(KeychainWarning::OtherUser) => was.0.as_ref(),
            Some(warning) if warning.hides_login() => {
                return Err(EngineError::Other(format!(
                    "Couldn't change Claude's login: {warning}"
                )));
            }
            Some(_) => None,
        };
        let credentials = compose_claude_credentials(&slot.credentials, live);
        let (oauth_account, user_id) = match &slot.claude_config {
            Some(cc) => (cc.get("oauthAccount").cloned(), cc.get("userID").cloned()),
            None => (None, None),
        };
        let oauth_account = oauth_account.unwrap_or_else(|| {
            serde_json::json!({
                "accountUuid": slot.account_key,
                "emailAddress": slot.profile.email,
                "organizationName": slot.profile.organization,
                "displayName": slot.profile.display_name,
            })
        });
        let user_id = user_id.filter(|v| v.is_string());
        // Merge the identity back into ~/.claude.json — everything else (caches,
        // project history, onboarding flags, mcpServers) is left untouched, which
        // is all Claude Code needs to treat this as a fresh login.
        self.replace_claude_login(claude, &was, ClaudeChange::SignIn(&credentials), |map| {
            map.insert("oauthAccount".into(), oauth_account.clone());
            match &user_id {
                Some(user_id) => {
                    map.insert("userID".into(), user_id.clone());
                }
                None => {
                    map.remove("userID");
                }
            }
        })
        .await
    }

    /// Replace the login in `claude`'s store, `was` as it was read there, as
    /// `credentials` says, and make `change` to the identity file, which says
    /// whose it is. Both or neither: one account's tokens under another's name
    /// are saved by the next list as that other's, whose own are then lost.
    ///
    /// So the file is made ready first, which refuses where it can't be
    /// written, and `was` is put back if it can't be replaced after all (it is
    /// a mount of its own, or no longer parses).
    async fn replace_claude_login(
        &self,
        claude: &LockedClaude,
        was: &ClaudeRead,
        credentials: ClaudeChange<'_>,
        change: impl Fn(&mut serde_json::Map<String, serde_json::Value>) + Send + Sync,
    ) -> Result<(), EngineError> {
        let file = &claude.store.config_file;
        let (before, staged) = stage_claude_identity(file, &change)?;
        let written = match credentials {
            // With another user name's Keychain item alone, Claude Code reads
            // the file: a sign-out is made there, as an item of this user's
            // would go before the MCP logins it still holds.
            ClaudeChange::SignOut(Some(credentials))
                if was.1 == Some(KeychainWarning::OtherUser) =>
            {
                write_claude_creds_file(&claude.store, credentials)?;
                Some((credentials, ClaudeCredsTarget::File))
            }
            ClaudeChange::SignIn(credentials) | ClaudeChange::SignOut(Some(credentials)) => Some((
                credentials,
                self.write_claude_credentials(claude, credentials).await?,
            )),
            ClaudeChange::SignOut(None) => None,
        };
        let mut committed = commit_claude_identity(file, &before, staged, &change);
        if let Err(refused) = &committed
            && let Some((written, target)) = written
        {
            match self
                .restore_claude_credentials(claude, was, written, target)
                .await
            {
                Ok(None) => {}
                Ok(Some(moved)) => {
                    committed = Err(EngineError::Other(format!("{refused} {moved}")));
                }
                Err(err) => {
                    tracing::warn!(error = %err, "Claude login not put back after its identity file could not be written");
                    committed = Err(EngineError::Other(format!("{refused} {err}")));
                }
            }
        }
        *lock(&self.inner.claude_credentials) = None;
        committed
    }

    /// Undo [`Self::write_claude_credentials`] of `written` over `was`, where
    /// it was put (`target`). What it answers is for the user: that the login
    /// is no longer kept where it was, or that there was none to put back and
    /// Claude Code is signed out, or, as an error, that it isn't back.
    async fn restore_claude_credentials(
        &self,
        claude: &LockedClaude,
        was: &ClaudeRead,
        written: &serde_json::Value,
        target: ClaudeCredsTarget,
    ) -> Result<Option<String>, EngineError> {
        // What was written is still there, or may be. A login may then be under
        // a name that isn't its own.
        let stuck = |ClaudeLeft { places, err }: ClaudeLeft| {
            let left = match has_claude_login(written) {
                false => "Claude Code may be signed out".to_string(),
                true => format!("{places} may still hold the login that was just written"),
            };
            claude_login_not_put_back(&left, &err)
        };
        match target {
            // Written only where the Keychain says it holds none, or none of
            // this user's, so `was` is the file's, though the Keychain didn't
            // answer when it was read.
            // With none, the Keychain was tried first, and may have made the
            // item though it said it had not.
            ClaudeCredsTarget::File => match &was.0 {
                Some(was) => write_claude_creds_file(&claude.store, was)
                    .map_err(|err| stuck(ClaudeLeft::in_file(&claude.store, err)))?,
                None => self
                    .remove_claude_credentials(claude)
                    .await
                    .map_err(stuck)?,
            },
            #[cfg(target_os = "macos")]
            ClaudeCredsTarget::Keychain => {
                let Some(service) = &claude.store.keychain_service else {
                    return Ok(None);
                };
                let back = match was {
                    (Some(was), None) => was.clone(),
                    (None, None) => {
                        self.remove_claude_credentials(claude)
                            .await
                            .map_err(stuck)?;
                        return Ok(None);
                    }
                    // This user had none there: Claude Code read the file.
                    (_, Some(KeychainWarning::OtherUser)) => {
                        keychain::delete_credentials(service)
                            .await
                            .map_err(|err| stuck(ClaudeLeft::in_keychain(err)))?;
                        return Ok(None);
                    }
                    // The Keychain never said what it held, so that can't be put back:
                    // signed out, rather than on another account than the one named.
                    (_, Some(_)) => {
                        let mut out = written.clone();
                        if let Some(map) = out.as_object_mut() {
                            map.remove("claudeAiOauth");
                        }
                        out
                    }
                };
                // Its item is there now, whether or not it says so when asked again.
                let Err(err) = keychain::write_credentials(service, &back).await else {
                    // Without a login, and it goes before the file, which
                    // Claude Code read until then.
                    return Ok(was.1.is_some().then(|| {
                        "macOS Keychain held an entry for Claude Code that couldn't be read, so \
                         Claude Code is now signed out. To sign in, run `claude` in a terminal \
                         and use /login, or switch accounts in Pill."
                            .into()
                    }));
                };
                // Rather than leave the new login there under the old one's
                // name: without the item, Claude Code reads the file. That
                // may last: with a file and no item, every later change here
                // is made in the file too ([`Self::write_claude_credentials`]),
                // until Claude Code itself saves a login, by its `/login` or
                // as it refreshes one, and so makes an item again. So it is
                // told, not only logged.
                tracing::warn!(error = %err, "Claude login not put back in the Keychain; using Claude Code's credentials file");
                keychain::delete_credentials(service)
                    .await
                    .map_err(|err| stuck(ClaudeLeft::in_keychain(err)))?;
                if let Err(err) = write_claude_creds_file(&claude.store, &back) {
                    // Nor is an older login the Keychain's item went before
                    // to be the one that is read now.
                    let left = match remove_if_exists(&claude.store.creds_file()) {
                        Ok(()) => "Claude Code is now signed out",
                        Err(_) => "Claude Code may now use an older login",
                    };
                    return Err(claude_login_not_put_back(left, &err));
                }
                // What was put there then is no login of before.
                if was.1.is_some() {
                    return Ok(Some(
                        "macOS Keychain held an entry for Claude Code that couldn't be read, and \
                         wouldn't take one in its place either, so Claude Code is now signed out. \
                         To sign in, and keep the login in the Keychain again, run `claude` in a \
                         terminal and use /login."
                            .into(),
                    ));
                }
                return Ok(Some(format!(
                    "macOS Keychain wouldn't take back what it held for Claude Code either, so \
                     that is now in {}, which only your user can read, until Claude Code next \
                     saves its login. To have it do so now, run `claude` in a terminal and sign \
                     in with /login.",
                    claude.store.creds_file().display()
                )));
            }
        }
        Ok(None)
    }

    fn activate_codex(&self, slot: &Slot) -> Result<(), EngineError> {
        std::fs::create_dir_all(&self.inner.config.codex_home)?;
        let json = serde_json::to_string_pretty(&slot.credentials)
            .map_err(|e| EngineError::Other(format!("serialize codex auth: {e}")))?;
        write_file_atomic(&self.inner.config.codex_auth_file(), json.as_bytes(), true)
    }

    /// The live login's account key, from the identity alone (no secret read
    /// for Claude). `store_key` names the entry for agents that keep one
    /// login per model provider (OpenCode, Pi); an entry that is there but
    /// can't be identified has no key.
    async fn live_account_key(
        &self,
        harness: HarnessId,
        store_key: Option<&str>,
    ) -> Option<String> {
        match harness {
            HarnessId::ClaudeCode => self.inner.config.claude_store().account_key(),
            HarnessId::Codex => self.detect_codex().map(|d| d.account_key),
            HarnessId::Cursor => self.detect_cursor().map(|d| d.account_key),
            HarnessId::Grok => self.detect_grok().map(|d| d.account_key),
            HarnessId::Devin => self.detect_devin().map(|d| d.account_key),
            HarnessId::Opencode | HarnessId::Pi => self
                .detect_keyed_entry(harness, store_key?)
                .await
                .flatten()
                .map(|d| d.account_key),
            _ => None,
        }
    }

    /// Whether a per-provider agent has a live entry under `store_key` at
    /// all, identified or not — a live login zeron can't identify is still
    /// never replaced unasked.
    fn has_live_entry(&self, harness: HarnessId, store_key: Option<&str>) -> bool {
        match harness {
            HarnessId::Opencode | HarnessId::Pi => {
                store_key.is_none_or(|key| self.live_keyed_entry(harness, key).is_some())
            }
            _ => false,
        }
    }

    /// A fresh sign-in replaces the live login when it IS the live account
    /// (a re-login — otherwise the next list would snapshot the old, possibly
    /// revoked, live tokens straight back over the fresh slot) or when there
    /// is no live login at all (nothing to strand; "add" must mean "works").
    /// Any other live login stays untouched — switching remains explicit.
    async fn adopt_if_live(&self, slot: &Slot) -> Result<(), EngineError> {
        // Before any lock too: a store that can't be locked is no reason to
        // fail a sign-in that leaves its login alone.
        if self.another_login_is_live(slot).await {
            return Ok(());
        }
        let claude = match slot.harness {
            HarnessId::ClaudeCode => Some(self.lock_claude().await?),
            _ => None,
        };
        self.adopt_locked(slot, claude.as_ref()).await
    }

    /// The rest of [`Self::adopt_if_live`], under `claude` for Claude Code:
    /// whose login is live is asked again, of the store that was locked.
    async fn adopt_locked(
        &self,
        slot: &Slot,
        claude: Option<&LockedClaude>,
    ) -> Result<(), EngineError> {
        if claude
            .and_then(|claude| claude.store.account_key())
            .is_some_and(|live| live != slot.account_key)
        {
            return Ok(());
        }
        let store_key = slot.store_key.as_deref();
        match slot.harness {
            HarnessId::ClaudeCode => {
                let claude = claude.expect("locked by the caller for Claude Code");
                self.activate_claude(slot, claude).await?
            }
            HarnessId::Codex => self.activate_codex(slot)?,
            HarnessId::Cursor => self.write_cursor_auth(&slot.credentials)?,
            HarnessId::Grok => self.write_grok_entry(store_key, &slot.credentials)?,
            HarnessId::Devin => self.write_devin_credentials(&slot.credentials)?,
            HarnessId::Opencode | HarnessId::Pi => {
                if let Some(key) = store_key {
                    self.write_keyed_entry(slot.harness, key, Some(&slot.credentials))?;
                }
            }
            _ => {}
        }
        *lock(&self.inner.claude_credentials) = None;
        Ok(())
    }

    /// Whether a live login of another account than `slot`'s is in its place.
    async fn another_login_is_live(&self, slot: &Slot) -> bool {
        let store_key = slot.store_key.as_deref();
        let live = self.live_account_key(slot.harness, store_key).await;
        let usable = match slot.harness {
            HarnessId::Cursor => self.cursor_live_usable(),
            _ => live.is_some() || self.has_live_entry(slot.harness, store_key),
        };
        usable && live.as_deref() != Some(slot.account_key.as_str())
    }

    /// Sign the CLI's live login out, so removing its slot sticks.
    async fn sign_out(
        &self,
        harness: HarnessId,
        store_key: Option<&str>,
        expected_account_key: &str,
    ) -> Result<(), EngineError> {
        if self.live_account_key(harness, store_key).await.as_deref() != Some(expected_account_key)
        {
            return Err(EngineError::Other(
                "The live login changed while it was being removed — refresh and try again.".into(),
            ));
        }
        match harness {
            HarnessId::ClaudeCode => {
                let claude = self.lock_claude().await?;
                let was = self.read_claude_credentials(&claude.store).await;
                if claude.store.account_key().as_deref() != Some(expected_account_key) {
                    return Err(EngineError::Other(
                        "The live login changed while it was being removed — refresh and try again."
                            .into(),
                    ));
                }
                // Only the account login goes — machine-shared MCP/plugin
                // OAuth in the same blob stays.
                let signed_out = was.0.clone().map(|mut credentials| {
                    if let Some(map) = credentials.as_object_mut() {
                        map.remove("claudeAiOauth");
                    }
                    credentials
                });
                // Nor by a file read in the Keychain's place: it may be stale,
                // and what else the Keychain holds would be written over. One
                // that holds nothing for anyone to read gets an entry without
                // a login, which goes before the file as any other does. With
                // another user name's alone the file is the live one, and is
                // all that is changed.
                let credentials = match was.1 {
                    None | Some(KeychainWarning::OtherUser) => signed_out.clone(),
                    Some(warning) if warning.hides_login() => {
                        return Err(EngineError::Other(format!(
                            "Couldn't sign Claude out: {warning}"
                        )));
                    }
                    Some(_) => Some(serde_json::json!({})),
                };
                let change = ClaudeChange::SignOut(credentials.as_ref());
                self.replace_claude_login(&claude, &was, change, |map| {
                    map.remove("oauthAccount");
                })
                .await?;
                // Claude Code read the file while the Keychain gave it no
                // login, so the one signed out may be there.
                if was.1 == Some(KeychainWarning::Unparseable)
                    && let Some(signed_out) = &signed_out
                    && let Err(err) = write_claude_creds_file(&claude.store, signed_out)
                {
                    tracing::warn!(error = %err, "Claude login left in its credentials file, which the Keychain goes before");
                }
            }
            HarnessId::Codex => remove_if_exists(&self.inner.config.codex_auth_file())?,
            HarnessId::Cursor => remove_if_exists(&self.inner.config.cursor_sdk_auth_file)?,
            // Only this login's own entry goes: other issuers (Grok) and
            // other providers' logins and API keys (OpenCode, Pi) stay.
            HarnessId::Grok => {
                let map_key = self
                    .detect_grok()
                    .and_then(|d| d.store_key)
                    .ok_or_else(|| {
                        EngineError::Other("Couldn't find grok's live login to sign out.".into())
                    })?;
                self.remove_grok_entry(&map_key)?;
            }
            HarnessId::Devin => remove_if_exists(&self.inner.config.devin_credentials_file)?,
            HarnessId::Opencode | HarnessId::Pi => {
                let key = store_key
                    .ok_or_else(|| EngineError::Other("That login names no provider.".into()))?;
                self.write_keyed_entry(harness, key, None)?;
            }
            _ => {
                return Err(EngineError::Other(
                    "That's the live login — it can't be removed here.".into(),
                ));
            }
        }
        Ok(())
    }

    // ── forget ──────────────────────────────────────────────────────────────

    pub async fn forget(
        &self,
        harness: HarnessId,
        account_id: &str,
    ) -> Result<AgentAccountsSnapshot, EngineError> {
        let forgotten = self.forget_unpublished(harness, account_id).await;
        self.published(forgotten)
    }

    async fn forget_unpublished(
        &self,
        harness: HarnessId,
        account_id: &str,
    ) -> Result<AgentAccountsSnapshot, EngineError> {
        // Reject anything that isn't a slot id (16 lowercase hex) BEFORE touching
        // the filesystem: `account_id` is a raw RPC string that becomes a path,
        // so a crafted id (`../../…`) must never reach `remove_file`.
        if account_id.len() != 16
            || !account_id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(EngineError::Other("Unknown account.".into()));
        }
        if harness == HarnessId::Hermes {
            // Hermes' rows are its own pool, not zeron slots.
            return Err(EngineError::Other(
                "Hermes keeps this login in its own credential pool — remove it with \
                 `hermes auth remove`."
                    .into(),
            ));
        }
        let _ops = self.inner.ops.lock().await;
        if harness == HarnessId::ClaudeCode {
            // Whose login is live is told by the slot that is about to go, so
            // it is read anew.
            *lock(&self.inner.claude_credentials) = None;
        }
        if harness == HarnessId::Muse {
            // Its own root, not a live store: signed out and deleted alone.
            self.forget_muse(account_id).await?;
            return self.list_locked(false).await;
        }
        let snapshot = self.list_locked(false).await?;
        let row = snapshot
            .accounts
            .iter()
            .find(|a| a.harness == harness && a.id == account_id);
        // Per-provider agents (OpenCode, Pi): the store entry this row is.
        let store_key = row.and_then(|a| a.provider.clone());
        if row.is_some_and(|a| a.active) {
            // Removing the live login signs the CLI out — dropping only the
            // slot would re-detect (and re-snapshot) it on the next list, and
            // the only account must stay removable.
            let expected = self
                .live_account_key(harness, store_key.as_deref())
                .await
                .ok_or_else(|| {
                    EngineError::Other(
                    "The live login changed while it was being removed — refresh and try again."
                        .into(),
                )
                })?;
            if slot_id_for(harness, &expected) != account_id {
                return Err(EngineError::Other(
                    "The live login changed while it was being removed — refresh and try again."
                        .into(),
                ));
            }
            self.sign_out(harness, store_key.as_deref(), &expected)
                .await?;
        }
        let file = self.slots_dir(harness)?.join(format!("{account_id}.json"));
        // Before the slot goes, as nothing else tells whose its login is. The
        // list above may not have: the Keychain needn't have shown it.
        if harness == HarnessId::ClaudeCode
            && let Some(removed) = self.read_slot(harness, account_id)
        {
            self.skip_replaced_claude_login(&removed);
        }
        if file.exists() {
            std::fs::remove_file(&file)?;
        }
        self.list_locked(false).await
    }

    // ── add-account OAuth flows ─────────────────────────────────────────────

    pub async fn start_login(&self, harness: HarnessId) -> Result<AgentLoginStart, EngineError> {
        self.start_login_for(harness, None).await
    }

    /// [`Self::start_login`] on behalf of `requester` — another device, whose
    /// browser finishes the sign-in. The login's loopback callback port is
    /// published for that device alone, for as long as the login runs.
    pub async fn start_login_for(
        &self,
        harness: HarnessId,
        requester: Option<&str>,
    ) -> Result<AgentLoginStart, EngineError> {
        self.start_login_with(harness, None, requester).await
    }

    /// [`Self::start_login_for`] for one model provider of an agent that
    /// keeps a login per provider (`provider`: OpenCode's `openai` /
    /// `github-copilot`, Pi's `openai-codex` / `github-copilot`, Hermes'
    /// `openai-codex` / `nous` / `xai-oauth` —
    /// `zeron_proto::providers::login_options`); `None` picks the agent's
    /// default. The new login joins its provider's group only: it takes
    /// over that provider's live login when there is none (or it re-signs
    /// that one in), and never touches another provider's.
    pub async fn start_login_with(
        &self,
        harness: HarnessId,
        provider: Option<&str>,
        requester: Option<&str>,
    ) -> Result<AgentLoginStart, EngineError> {
        self.start_login_in(harness, provider, requester, &std::collections::BTreeMap::new())
            .await
    }

    /// [`Self::start_login_with`], the sign-in run with `env` on top of the
    /// engine's own variables. Antigravity's sign-in takes them: a
    /// `GEMINI_HOME` there is where it signs in and where the login is then
    /// looked for, and `SSH_CONNECTION` / `AGY_ACP_FORCE_FILE_STORAGE` (agy
    /// keeps its token in a file then) leave the Keychain out of that look.
    /// Muse's takes them too: its `XDG_CONFIG_HOME` is the one root it signs
    /// in at, file-backed, and no slot is kept for it.
    /// No other agent's sign-in takes variables yet: given any, it is refused,
    /// so a caller never believes a login landed somewhere it did not.
    pub async fn start_login_in(
        &self,
        harness: HarnessId,
        provider: Option<&str>,
        requester: Option<&str>,
        env: &std::collections::BTreeMap<String, String>,
    ) -> Result<AgentLoginStart, EngineError> {
        if !env.is_empty() && !matches!(harness, HarnessId::Antigravity | HarnessId::Muse) {
            return Err(EngineError::Other(format!(
                "a sign-in for {harness:?} takes no variables of its own"
            )));
        }
        self.sweep_flows();
        let provider = provider.filter(|p| !p.is_empty());
        let mut start = match harness {
            HarnessId::ClaudeCode => {
                // A new start supersedes any earlier Claude flow and its
                // loopback listener (the others reap the same way).
                self.reap_spawned_flows(HarnessId::ClaudeCode);
                self.start_claude_login().await
            }
            HarnessId::Codex => self.start_codex_login(requester).await?,
            HarnessId::Cursor => self.start_cursor_login().await?,
            HarnessId::Antigravity => self.start_antigravity_login(requester, env),
            HarnessId::Grok => self.start_grok_login(requester).await?,
            HarnessId::Devin => self.start_devin_login(requester)?,
            // Every agent from the ACP registry: its own sign-in, `provider`
            // naming one of the methods it offers.
            HarnessId::Registry(agent) => self.start_registry_login(agent, provider, requester)?,
            // Given variables, Muse signs in at the config root they name
            // (a node's own folder for it), with no slot kept.
            HarnessId::Muse if !env.is_empty() => self.start_muse_login_in(env).await?,
            HarnessId::Muse => self.start_muse_login().await?,
            HarnessId::Opencode => match provider.unwrap_or("openai") {
                "openai" => {
                    self.start_openai_login(HarnessId::Opencode, "openai")
                        .await?
                }
                "github-copilot" => self.start_copilot_login(HarnessId::Opencode).await?,
                other => return Err(stores::unsupported_login(harness, other)),
            },
            HarnessId::Pi => match provider.unwrap_or("openai-codex") {
                "openai-codex" => {
                    self.start_openai_login(HarnessId::Pi, "openai-codex")
                        .await?
                }
                "github-copilot" => self.start_copilot_login(HarnessId::Pi).await?,
                "anthropic" => self.start_pi_claude_login().await?,
                other => return Err(stores::unsupported_login(harness, other)),
            },
            HarnessId::Hermes => {
                let provider = provider.unwrap_or("openai-codex");
                if !stores::HERMES_LOGINS.contains(&provider) {
                    return Err(stores::unsupported_login(harness, provider));
                }
                self.start_hermes_login(provider).await?
            }
            other => {
                return Err(EngineError::Other(format!(
                    "agent logins are not supported for {other:?}"
                )));
            }
        };
        if start.callback_port.is_none() {
            start.callback_port = loopback_port(&start.url);
        }
        if let (Some(requester), Some(port)) = (requester, start.callback_port) {
            self.inner
                .callback_routes
                .register(&start.login_id, port, requester, FLOW_TTL);
        }
        Ok(start)
    }

    /// Claude: the CLI's own automatic login — PKCE against a loopback
    /// `localhost:<port>/callback` we serve, finishing when the browser lands
    /// there. Pasting the code is the fallback when no port can be bound.
    async fn start_claude_login(&self) -> AgentLoginStart {
        self.start_claude_login_with(None).await
    }

    /// [`Self::start_claude_login`]; with `capture`, the redeemed tokens go
    /// there instead of a slot / the live login.
    async fn start_claude_login_with(&self, capture: Option<CaptureSink>) -> AgentLoginStart {
        match tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await {
            Ok(listener) => match listener.local_addr() {
                Ok(address) => self.start_claude_loopback_login(listener, address.port(), capture),
                Err(error) => {
                    tracing::warn!(%error, "Claude login callback has no port; pasting the code instead");
                    self.start_claude_paste_login_with(capture)
                }
            },
            Err(error) => {
                tracing::warn!(%error, "no loopback port for the Claude login; pasting the code instead");
                self.start_claude_paste_login_with(capture)
            }
        }
    }

    fn start_claude_loopback_login(
        &self,
        listener: tokio::net::TcpListener,
        port: u16,
        capture: Option<CaptureSink>,
    ) -> AgentLoginStart {
        let login_id = new_id();
        let (verifier, challenge) = pkce_pair();
        // 32 random bytes, like the CLI's own `state` — Anthropic's authorize
        // page rejects a shorter one as "Invalid request format".
        let state = random_url_token();
        let redirect = format!("http://localhost:{port}/callback");
        let url = format!(
            "{CLAUDE_LOOPBACK_AUTHORIZE_URL}?code=true&client_id={CLAUDE_CLIENT_ID}\
             &response_type=code&redirect_uri={}&scope={}&code_challenge={challenge}\
             &code_challenge_method=S256&state={state}",
            urlencode(&redirect),
            urlencode(CLAUDE_LOOPBACK_SCOPES),
        );
        let task_state = Arc::new(Mutex::new(TaskLoginState {
            url: Some(url.clone()),
            ..Default::default()
        }));
        let this = self.clone();
        let outcome_state = task_state.clone();
        let handle = tokio::spawn(async move {
            let outcome = this
                .finish_claude_loopback_login(
                    listener,
                    &state,
                    &verifier,
                    &redirect,
                    capture.as_ref(),
                )
                .await;
            lock(&outcome_state).outcome = Some(outcome.map_err(|e| e.to_string()));
        });
        lock(&self.inner.flows).insert(
            login_id.clone(),
            LoginFlow::Task {
                harness: HarnessId::ClaudeCode,
                started_at: Instant::now(),
                state: task_state,
                handle,
                home: None,
                port: None,
            },
        );
        AgentLoginStart {
            login_id,
            url,
            mode: AgentLoginMode::Browser,
            callback_port: Some(port),
        }
    }

    /// Wait for the browser on the loopback callback, redeem its code, and
    /// answer the browser: the CLI's success page, or why it failed.
    async fn finish_claude_loopback_login(
        &self,
        listener: tokio::net::TcpListener,
        state: &str,
        verifier: &str,
        redirect: &str,
        capture: Option<&CaptureSink>,
    ) -> Result<(), EngineError> {
        use tokio::io::AsyncWriteExt as _;
        let (callback, mut browser) = await_claude_callback(&listener, state).await;
        drop(listener);
        let result = match callback {
            Ok(code) => {
                self.redeem_claude_code(
                    &self.inner.endpoints.claude_loopback_token,
                    &code,
                    state,
                    verifier,
                    redirect,
                    CLAUDE_LOOPBACK_SCOPES,
                    capture,
                )
                .await
            }
            Err(message) => Err(EngineError::Other(message)),
        };
        let response = match &result {
            Ok(()) => http_response(
                "302 Found",
                &[("Location", CLAUDE_LOOPBACK_SUCCESS_URL)],
                "",
            ),
            Err(error) => http_response(
                "400 Bad Request",
                &[("Content-Type", "text/html; charset=utf-8")],
                &format!(
                    "<!doctype html><title>Sign-in failed</title><p>{}</p>\
                     <p>Return to Pill to try again.</p>",
                    html_escape(&zeron_harness::redact::redact_output(&error.to_string()))
                ),
            ),
        };
        let _ = browser.write_all(response.as_bytes()).await;
        let _ = browser.shutdown().await;
        result
    }

    /// The paste-code fallback: Anthropic's manual redirect shows the code
    /// for the user to paste back ([`Self::complete_login`]).
    #[cfg(test)]
    fn start_claude_paste_login(&self) -> AgentLoginStart {
        self.start_claude_paste_login_with(None)
    }

    fn start_claude_paste_login_with(&self, capture: Option<CaptureSink>) -> AgentLoginStart {
        let login_id = new_id();
        let (verifier, challenge) = pkce_pair();
        let state = random_url_token();
        let url = format!(
            "https://claude.ai/oauth/authorize?code=true&client_id={CLAUDE_CLIENT_ID}\
             &response_type=code&redirect_uri={}&scope={}&code_challenge={challenge}\
             &code_challenge_method=S256&state={state}",
            urlencode(CLAUDE_REDIRECT),
            urlencode(CLAUDE_SCOPES),
        );
        lock(&self.inner.flows).insert(
            login_id.clone(),
            LoginFlow::Claude {
                verifier,
                state,
                started_at: Instant::now(),
                capture,
            },
        );
        AgentLoginStart {
            login_id,
            url,
            mode: AgentLoginMode::PasteCode,
            callback_port: None,
        }
    }

    /// Supersede — and reap — any pending spawned flow for `harness` (codex:
    /// `codex login` binds a fixed loopback OAuth port, so a lingering flow
    /// makes every retry exit on EADDRINUSE; cursor: one flow is simply the
    /// sane state).
    fn reap_spawned_flows(&self, harness: HarnessId) {
        let stale: Vec<String> = lock(&self.inner.flows)
            .iter()
            .filter(|(_, f)| {
                matches!(
                    f,
                    LoginFlow::Spawned { harness: h, .. } | LoginFlow::Task { harness: h, .. }
                        if *h == harness
                )
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in stale {
            self.cancel_login(&id);
        }
    }

    /// Cancel every pending flow holding the fixed loopback `port` — the
    /// ChatGPT sign-ins (codex's, OpenCode's, Pi's) all need 1455, and a
    /// lingering one makes every retry fail to bind.
    fn reap_port_flows(&self, port: u16) {
        let stale: Vec<String> = lock(&self.inner.flows)
            .iter()
            .filter(|(_, f)| match f {
                LoginFlow::Task { port: Some(p), .. } => *p == port,
                LoginFlow::Spawned {
                    harness: HarnessId::Codex,
                    ..
                } => port == oauth::OPENAI_LOOPBACK_PORT,
                _ => false,
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in stale {
            self.cancel_login(&id);
        }
    }

    /// Spawn a CLI login child, register it as a [`LoginFlow::Spawned`], and
    /// wait briefly for the sign-in page it prints. `home` is the flow's
    /// throwaway dir — reclaimed on any failure here, and on cancel/finish.
    #[allow(clippy::too_many_arguments)]
    async fn spawn_login_child(
        &self,
        login_id: String,
        harness: HarnessId,
        mut command: zeron_harness::process::Command,
        home: PathBuf,
        completion: SpawnedCompletion,
        scan_url: fn(&str) -> Option<String>,
        requester: Option<&str>,
    ) -> Result<AgentLoginStart, EngineError> {
        command
            .stdin(zeron_harness::process::Stdio::null())
            .stdout(zeron_harness::process::Stdio::piped())
            .stderr(zeron_harness::process::Stdio::piped());
        let child = match zeron_harness::process::spawn_agent(&mut command) {
            Ok(child) => child,
            Err(err) => {
                let _ = std::fs::remove_dir_all(&home);
                let cli = stores::cli_name(harness);
                return Err(EngineError::Other(
                    if err.kind() == std::io::ErrorKind::NotFound {
                        format!("The `{cli}` CLI was not found on this device — install it first.")
                    } else {
                        format!("Could not start the {cli} sign-in: {err}")
                    },
                ));
            }
        };
        let (child, output, exit) = wire_login_child(child);
        lock(&self.inner.flows).insert(
            login_id.clone(),
            LoginFlow::Spawned {
                harness,
                child,
                home,
                completion,
                started_at: Instant::now(),
                output: output.clone(),
                exit: exit.clone(),
                scan_url,
                requester: requester.map(str::to_string),
            },
        );
        let url = await_login_url(&output, &exit, scan_url).await;
        Ok(AgentLoginStart {
            login_id,
            url,
            mode: AgentLoginMode::Browser,
            callback_port: None,
        })
    }

    async fn start_codex_login(
        &self,
        requester: Option<&str>,
    ) -> Result<AgentLoginStart, EngineError> {
        self.reap_spawned_flows(HarnessId::Codex);
        // `codex login` binds the same fixed port as the ChatGPT sign-ins.
        self.reap_port_flows(oauth::OPENAI_LOOPBACK_PORT);
        let login_id = new_id();
        // A throwaway CODEX_HOME isolates the new login completely — the live
        // ~/.codex session is never touched until the user explicitly switches.
        let home = self.login_home(&login_id)?;
        // Resolve through the harness itself (`CODEX_EXECUTABLE`, PATH, the
        // login-shell snapshot, install dirs — the Windows npm payload
        // included) and compose the same child PATH a chat run gets, so
        // account login never diverges from what the harness can launch.
        let mut command = match zeron_harness::codex::login_command(&home) {
            Ok(command) => command,
            Err(err) => {
                let _ = std::fs::remove_dir_all(&home);
                return Err(EngineError::Other(match err {
                    zeron_harness::HarnessError::NotInstalled(hint) => {
                        format!(
                            "The `codex` CLI was not found on this device — install it first. ({hint})"
                        )
                    }
                    other => format!("Could not resolve the codex CLI for login: {other}"),
                }));
            }
        };
        command
            .stdin(zeron_harness::process::Stdio::null())
            .stdout(zeron_harness::process::Stdio::piped())
            .stderr(zeron_harness::process::Stdio::piped());
        // The CLI opens the authorization tab itself (via the `webbrowser`
        // crate) AND the app opens the page when this start reply lands —
        // users got TWO identical auth.openai.com tabs. `webbrowser` prefers
        // $BROWSER over xdg-open, so a no-op script there keeps the CLI's
        // open quiet; a failed open is advisory to `codex login` (it prints
        // the URL and keeps serving the loopback callback either way).
        #[cfg(unix)]
        if let Some(noop_browser) = ensure_noop_browser(&self.inner.config.root_dir()) {
            command.env("BROWSER", noop_browser);
        }
        // codex prints the authorize URL (to stderr as of 0.142 — scan both
        // streams); grab it so the app can open the single authorization tab
        // (the CLI's own browser-open is suppressed via BROWSER above).
        self.spawn_login_child(
            login_id,
            HarnessId::Codex,
            command,
            home,
            SpawnedCompletion::CredentialFile,
            scan_openai_url,
            requester,
        )
        .await
    }

    /// Sign in to `harness` for a credential that LEAVES this device — the
    /// Cloud credential vault (docs/design/cloud-device.md, "Sign-in stays on
    /// the device"). The provider's own flow runs exactly as for "Add
    /// account", but the result goes to `capture` and nowhere else: no slot,
    /// no live credential store or Keychain, no adoption. This device's own
    /// login is untouched and the capturer is the grant's only refresher.
    ///
    /// Same lifecycle as [`Self::start_login`]: the reply is an
    /// [`AgentLoginStart`]; a `browser` flow is polled with
    /// [`Self::poll_login`] (`done` once `capture` succeeded, its message on
    /// failure), a `paste-code` flow is finished with [`Self::complete_login`],
    /// and [`Self::cancel_login`] stops either. Abandoned flows are reaped
    /// after [`FLOW_TTL`].
    pub async fn start_capture_login(
        &self,
        harness: HarnessId,
        capture: CaptureSink,
    ) -> Result<AgentLoginStart, EngineError> {
        self.sweep_flows();
        let mut start = match harness {
            HarnessId::ClaudeCode => {
                self.reap_spawned_flows(HarnessId::ClaudeCode);
                self.start_claude_login_with(Some(capture)).await
            }
            HarnessId::Codex => self.start_codex_capture(capture).await?,
            other => {
                return Err(EngineError::Other(format!(
                    "{other:?} sign-ins can't be connected to Cloud"
                )));
            }
        };
        if start.callback_port.is_none() {
            start.callback_port = loopback_port(&start.url);
        }
        Ok(start)
    }

    /// Codex half of [`Self::start_capture_login`]: `codex login` into a
    /// throwaway `CODEX_HOME`; once its `auth.json` holds a ChatGPT token set
    /// it goes to `capture` and the home is shredded. Holds ChatGPT's fixed
    /// callback port like every Codex sign-in, so a newer one supersedes it.
    async fn start_codex_capture(
        &self,
        capture: CaptureSink,
    ) -> Result<AgentLoginStart, EngineError> {
        self.reap_spawned_flows(HarnessId::Codex);
        self.reap_port_flows(oauth::OPENAI_LOOPBACK_PORT);
        let login_id = new_id();
        let home = self.login_home(&login_id)?;
        // From here on every exit path — error, success, cancel (abort),
        // engine shutdown — shreds the throwaway home.
        let shred = ShredOnDrop(home.clone());
        let cli = lock(&self.inner.cli_overrides)
            .get(&HarnessId::Codex)
            .cloned();
        let mut command = match cli {
            Some(cli) => {
                let mut command = zeron_harness::process::Command::new(cli);
                command.arg("login").env("CODEX_HOME", &home);
                command
            }
            None => zeron_harness::codex::login_command(&home).map_err(|err| {
                EngineError::Other(match err {
                    zeron_harness::HarnessError::NotInstalled(hint) => format!(
                        "The `codex` CLI was not found on this device — install it first. ({hint})"
                    ),
                    other => format!("Could not resolve the codex CLI for login: {other}"),
                })
            })?,
        };
        command
            .stdin(zeron_harness::process::Stdio::null())
            .stdout(zeron_harness::process::Stdio::piped())
            .stderr(zeron_harness::process::Stdio::piped());
        // The app opens the one authorization tab (see `start_codex_login`).
        #[cfg(unix)]
        if let Some(noop_browser) = ensure_noop_browser(&self.inner.config.root_dir()) {
            command.env("BROWSER", noop_browser);
        }
        let child = zeron_harness::process::spawn_agent(&mut command).map_err(|err| {
            EngineError::Other(if err.kind() == std::io::ErrorKind::NotFound {
                "The `codex` CLI was not found on this device — install it first.".into()
            } else {
                format!("Could not start the codex sign-in: {err}")
            })
        })?;
        let (child, output, exit) = wire_login_child(child);
        let kill = KillOnDrop(child);
        let url = await_login_url(&output, &exit, scan_openai_url).await;
        if url.is_empty()
            && let Some(code) = *lock(&exit)
        {
            return Err(EngineError::Other(login_child_failure(code, &output)));
        }
        let state = Arc::new(Mutex::new(TaskLoginState {
            url: (!url.is_empty()).then(|| url.clone()),
            ..Default::default()
        }));
        let task_state = state.clone();
        let auth_file = home.join("auth.json");
        let handle = tokio::spawn(async move {
            let waited = tokio::time::timeout(
                FLOW_TTL,
                await_codex_capture(&auth_file, &output, &exit, &task_state),
            )
            .await
            .unwrap_or_else(|_| Err("The sign-in timed out — start again.".into()));
            // The CLI answers the browser right after writing auth.json; give
            // it a moment to exit on its own, then stop it either way.
            if waited.is_ok() {
                for _ in 0..30 {
                    if lock(&exit).is_some() {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
            drop(kill);
            // Off the disk before the upload: the token set lives on only in
            // this task's memory until the capturer has it.
            drop(shred);
            let outcome = match waited {
                Ok(auth) => capture(auth).await,
                Err(message) => Err(message),
            };
            lock(&task_state).outcome = Some(outcome);
        });
        lock(&self.inner.flows).insert(
            login_id.clone(),
            LoginFlow::Task {
                harness: HarnessId::Codex,
                started_at: Instant::now(),
                state,
                handle,
                // The task's own guard shreds the home; a plain remove here
                // could beat it to the files.
                home: None,
                port: Some(oauth::OPENAI_LOOPBACK_PORT),
            },
        );
        Ok(AgentLoginStart {
            login_id,
            url,
            mode: AgentLoginMode::Browser,
            callback_port: None,
        })
    }

    /// Antigravity: its ACP server's own Google sign-in. The start replies at
    /// once — a first sign-in may download a large server — and polls carry
    /// the browser url once the server prints it. A server that already holds
    /// a valid token answers `authenticate` without any browser at all, which
    /// is success: the poll reports done and the list shows the login.
    fn start_antigravity_login(
        &self,
        requester: Option<&str>,
        env: &std::collections::BTreeMap<String, String>,
    ) -> AgentLoginStart {
        self.reap_spawned_flows(HarnessId::Antigravity);
        let login_id = new_id();
        let state = Arc::new(Mutex::new(TaskLoginState {
            requester: requester.map(str::to_string),
            ..Default::default()
        }));
        #[cfg(unix)]
        let browser = {
            self.inner
                .config
                .private_root()
                .ok()
                .and_then(|root| ensure_noop_browser(&root))
        };
        #[cfg(not(unix))]
        let browser = None;
        let (home, keychain) = antigravity_login_home(
            self.inner.config.antigravity_home.as_deref(),
            self.inner.config.antigravity_keychain,
            env,
        );
        let options = zeron_harness::acp::SignInOptions {
            browser,
            env: env
                .iter()
                .map(|(key, value)| (key.clone(), std::ffi::OsString::from(value)))
                .collect(),
            ..Default::default()
        };
        let task_state = state.clone();
        let handle = tokio::spawn(async move {
            let progress_state = task_state.clone();
            let mut outcome = zeron_harness::AcpHarness::antigravity()
                .sign_in_with(options, move |progress| {
                    if let zeron_harness::acp::SignInProgress::OpenBrowser(url) = progress {
                        lock(&progress_state).url = Some(url);
                    }
                })
                .await
                .map_err(|e| e.to_string());
            // A success the list can't show would drop the user back at
            // "Connect" with no word why — say where the login went missing.
            if outcome.is_ok()
                && let Some(home) = &home
                && detect_antigravity_login(home, keychain).await.is_none()
            {
                outcome = Err(format!(
                    "Antigravity reported a successful sign-in, but no login was saved in {}.",
                    home.join("antigravity-acp").display()
                ));
            }
            lock(&task_state).outcome = Some(outcome);
        });
        lock(&self.inner.flows).insert(
            login_id.clone(),
            LoginFlow::Task {
                harness: HarnessId::Antigravity,
                started_at: Instant::now(),
                state,
                handle,
                home: None,
                port: None,
            },
        );
        AgentLoginStart {
            login_id,
            url: String::new(),
            mode: AgentLoginMode::Browser,
            callback_port: None,
        }
    }

    /// Cursor: the SDK's own PKCE browser flow, driven through the zeron shim
    /// in login mode. The minted key lands in a throwaway store file (never
    /// the live `~/.cursor/sdk/auth.json`), then snapshots into a slot on
    /// poll — mirroring codex's throwaway `CODEX_HOME`.
    async fn start_cursor_login(&self) -> Result<AgentLoginStart, EngineError> {
        self.reap_spawned_flows(HarnessId::Cursor);
        let login_id = new_id();
        let home = self.login_home(&login_id)?;
        let cmd = zeron_harness::cursor::login_command(&home.join("auth.json"))
            .await
            .map_err(|e| {
                let _ = std::fs::remove_dir_all(&home);
                EngineError::Other(format!("Could not start the Cursor login: {e}"))
            })?;
        self.spawn_login_child(
            login_id,
            HarnessId::Cursor,
            cmd,
            home,
            SpawnedCompletion::CredentialFile,
            scan_cursor_url,
            None,
        )
        .await
    }

    /// Exchange the pasted `code#state` for tokens and save the account as a
    /// slot (see [`Self::adopt_if_live`] for when it also becomes live).
    pub async fn complete_login(
        &self,
        login_id: &str,
        code: &str,
    ) -> Result<AgentAccountsSnapshot, EngineError> {
        let (verifier, expected_state, capture) = match lock(&self.inner.flows).get(login_id) {
            Some(LoginFlow::Claude {
                verifier,
                state,
                capture,
                ..
            }) => (verifier.clone(), state.clone(), capture.clone()),
            _ => {
                return Err(EngineError::Other(
                    "This sign-in attempt expired — start again.".into(),
                ));
            }
        };
        let (auth_code, state) = match code.trim().split_once('#') {
            Some((c, s)) => (c.to_string(), s.to_string()),
            None => (code.trim().to_string(), expected_state.clone()),
        };
        if state != expected_state {
            return Err(EngineError::Other(
                "That code belongs to a different sign-in — start again.".into(),
            ));
        }
        if auth_code.is_empty() {
            return Err(EngineError::Other(
                "That code looks empty — paste the whole code.".into(),
            ));
        }
        self.redeem_claude_code(
            CLAUDE_TOKEN_URL,
            &auth_code,
            &state,
            &verifier,
            CLAUDE_REDIRECT,
            CLAUDE_SCOPES,
            capture.as_ref(),
        )
        .await?;
        self.remove_flow(login_id);
        self.list(false).await
    }

    /// Redeem a Claude authorization code at `token_url` and save the account
    /// as a slot (see [`Self::adopt_if_live`] for when it also becomes live).
    /// `redirect` must be the one the authorize url named. With `capture`
    /// the `claudeAiOauth` blob goes there INSTEAD: no slot, no live store,
    /// no Keychain — the capturer becomes the grant's only holder.
    #[allow(clippy::too_many_arguments)]
    async fn redeem_claude_code(
        &self,
        token_url: &str,
        auth_code: &str,
        state: &str,
        verifier: &str,
        redirect: &str,
        default_scopes: &str,
        capture: Option<&CaptureSink>,
    ) -> Result<(), EngineError> {
        let token = self
            .inner
            .http
            .post(token_url)
            .json(&serde_json::json!({
                "grant_type": "authorization_code",
                "code": auth_code,
                "state": state,
                "client_id": CLAUDE_CLIENT_ID,
                "redirect_uri": redirect,
                "code_verifier": verifier,
            }))
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| EngineError::Other(format!("token exchange failed: {e}")))?;
        if !token.status().is_success() {
            let status = token.status();
            // Never echo the body: it can carry token material on odd errors,
            // and the loopback page shows this message to the browser.
            return Err(EngineError::Other(format!(
                "Anthropic rejected the code ({status}) — try again."
            )));
        }
        let token: serde_json::Value = token
            .json()
            .await
            .map_err(|e| EngineError::Other(format!("token exchange returned junk: {e}")))?;

        let access_token = str_field(&token, "access_token");
        let refresh_token = str_field(&token, "refresh_token");
        let expires_in = token
            .get("expires_in")
            .and_then(|v| v.as_i64())
            .unwrap_or(3600);
        let (Some(access_token), Some(refresh_token)) = (access_token, refresh_token) else {
            return Err(EngineError::Other(
                "Anthropic returned no usable tokens — try signing in again.".into(),
            ));
        };

        // Best-effort profile fetch — fills in the plan/org the way Claude Code does.
        let profile: Option<serde_json::Value> = match self
            .inner
            .http
            .get(&self.inner.endpoints.claude_profile)
            .bearer_auth(&access_token)
            .header("anthropic-beta", "oauth-2025-04-20")
            .send()
            .await
        {
            Ok(res) if res.status().is_success() => res.json().await.ok(),
            _ => None,
        };
        let empty = serde_json::json!({});
        let p_account = profile
            .as_ref()
            .and_then(|p| p.get("account"))
            .unwrap_or(&empty);
        let p_org = profile
            .as_ref()
            .and_then(|p| p.get("organization"))
            .unwrap_or(&empty);
        let t_account = token.get("account").unwrap_or(&empty);
        let t_org = token.get("organization").unwrap_or(&empty);

        let email = str_field(p_account, "email_address")
            .or_else(|| str_field(t_account, "email_address"))
            .ok_or_else(|| {
                EngineError::Other("Could not identify the signed-in account.".into())
            })?;
        let account_uuid = str_field(p_account, "uuid")
            .or_else(|| str_field(t_account, "uuid"))
            .unwrap_or_else(|| email.clone());
        let org_name = str_field(p_org, "name").or_else(|| str_field(t_org, "name"));
        let org_type = str_field(p_org, "organization_type");
        let rate_tier = str_field(p_org, "rate_limit_tier");
        let display_name =
            str_field(p_account, "display_name").or_else(|| str_field(p_account, "full_name"));
        let subscription_type = match org_type.as_deref() {
            Some("claude_max") => Some("max"),
            Some("claude_pro") => Some("pro"),
            Some("claude_team") => Some("team"),
            Some("claude_enterprise") => Some("enterprise"),
            _ => None,
        };

        let scopes: Vec<String> = str_field(&token, "scope")
            .unwrap_or_else(|| default_scopes.to_string())
            .split(' ')
            .map(str::to_string)
            .collect();
        let mut oauth = serde_json::json!({
            "accessToken": access_token,
            "refreshToken": refresh_token,
            "expiresAt": now_ms() + expires_in * 1000,
            "scopes": scopes,
        });
        if let (Some(sub), Some(map)) = (subscription_type, oauth.as_object_mut()) {
            map.insert("subscriptionType".into(), serde_json::json!(sub));
        }
        if let Some(capture) = capture {
            // The login's identity rides along (never secret): Cloud keeps
            // several logins and tells them apart by it.
            let profile = serde_json::json!({
                "email": email,
                "displayName": display_name,
                "organization": org_name,
                "plan": claude_plan(org_type.as_deref(), rate_tier.as_deref()),
            });
            return capture(serde_json::json!({ "credential": oauth, "profile": profile }))
                .await
                .map_err(EngineError::Other);
        }
        let mut oauth_account = serde_json::json!({
            "accountUuid": account_uuid,
            "emailAddress": email,
            "organizationUuid": str_field(p_org, "uuid").or_else(|| str_field(t_org, "uuid")),
            "organizationName": org_name,
            "displayName": display_name,
        });
        if let Some(map) = oauth_account.as_object_mut() {
            if let Some(t) = &org_type {
                map.insert("organizationType".into(), serde_json::json!(t));
            }
            if let Some(t) = &rate_tier {
                map.insert("organizationRateLimitTier".into(), serde_json::json!(t));
            }
        }

        let slot = Slot {
            id: slot_id_for(HarnessId::ClaudeCode, &account_uuid),
            harness: HarnessId::ClaudeCode,
            account_key: account_uuid.clone(),
            profile: SlotProfile {
                email,
                display_name,
                organization: org_name,
                plan: claude_plan(org_type.as_deref(), rate_tier.as_deref()),
                auth_kind: AgentAuthKind::Oauth,
            },
            credentials: serde_json::json!({ "claudeAiOauth": oauth }),
            claude_config: Some(serde_json::json!({ "oauthAccount": oauth_account })),
            saved_at: now_ms(),
            created_at: None,
            store_key: None,
        };
        let _ops = self.inner.ops.lock().await;
        // By the live login the next list tells whether what is remembered below
        // is kept, so it is read anew.
        *lock(&self.inner.claude_credentials) = None;
        let replaced = self.read_slot(HarnessId::ClaudeCode, &slot.id);
        // Before the slot is written over, as nothing else tells whose the login
        // in it is.
        if let Some(replaced) = &replaced {
            self.skip_replaced_claude_login(replaced);
        }
        self.write_slot(&slot)?;
        self.adopt_if_live(&slot).await
    }

    pub async fn poll_login(&self, login_id: &str) -> Result<AgentLoginPoll, EngineError> {
        self.sweep_flows();
        if let Some(poll) = self.poll_task_login(login_id) {
            return Ok(poll);
        }
        let (harness, home, completion, exit, output, scan_url, requester) =
            match lock(&self.inner.flows).get(login_id) {
                None => {
                    return Err(EngineError::Other(
                        "This sign-in attempt expired — start again.".into(),
                    ));
                }
                Some(LoginFlow::Claude { .. }) => {
                    return Ok(AgentLoginPoll {
                code: None,
                        status: AgentLoginStatus::Pending,
                        message: None,
                        url: None,
                        callback_port: None,
                    });
                }
                Some(LoginFlow::Task { .. }) => unreachable!("task logins poll above"),
                Some(LoginFlow::Spawned {
                    harness,
                    home,
                    completion,
                    exit,
                    output,
                    scan_url,
                    requester,
                    ..
                }) => (
                    *harness,
                    home.clone(),
                    *completion,
                    exit.clone(),
                    output.clone(),
                    *scan_url,
                    requester.clone(),
                ),
            };
        let exited = *lock(&exit);
        let detected = match completion {
            SpawnedCompletion::CredentialFile => {
                read_json(&home.join("auth.json")).and_then(|auth| match harness {
                    HarnessId::Codex => parse_codex_auth(auth),
                    HarnessId::Cursor => parse_cursor_auth(auth),
                    HarnessId::Grok => stores::parse_grok_auth(auth),
                    _ => None,
                })
            }
            SpawnedCompletion::ExitSuccess => None,
        };
        if let Some(detected) = detected {
            let _ops = self.inner.ops.lock().await;
            self.snapshot_detected(harness, &detected)?;
            // "Connect" semantics: with no (usable) live login, or a re-login
            // of the live account, the fresh login becomes the live one.
            let id = slot_id_for(harness, &detected.account_key);
            if let Some(slot) = self.read_slots(harness).into_iter().find(|s| s.id == id) {
                self.adopt_if_live(&slot).await?;
            }
            self.cancel_login(login_id);
            return Ok(AgentLoginPoll {
                code: None,
                status: AgentLoginStatus::Done,
                message: None,
                url: None,
                callback_port: None,
            });
        }
        if completion == SpawnedCompletion::ExitSuccess && exited == Some(Some(0)) {
            self.cancel_login(login_id);
            return Ok(AgentLoginPoll {
                code: None,
                status: AgentLoginStatus::Done,
                message: None,
                url: None,
                callback_port: None,
            });
        }
        if let Some(code) = exited {
            self.cancel_login(login_id);
            let message = if code == Some(0) {
                "The sign-in finished without credentials.".to_string()
            } else {
                let output = lock(&output);
                // The cursor shim reports failures as a JSONL fatal frame;
                // the CLIs print plain text. Surface the human part.
                scan_shim_fatal(&output).unwrap_or_else(|| {
                    strip_ansi(&output)
                        .trim()
                        .lines()
                        .last()
                        .unwrap_or("sign-in failed")
                        .to_string()
                })
            };
            // A CLI's last words can carry an authorize url, a device code or
            // worse — never hand them to the UI (or a log) raw.
            return Ok(AgentLoginPoll {
                code: None,
                status: AgentLoginStatus::Error,
                message: Some(zeron_harness::redact::redact_output(&message)),
                url: None,
                callback_port: None,
            });
        }
        // Still waiting: re-report the sign-in page (a page printed after
        // the start's short wait only reaches the app here) and any device
        // code the user has to type in.
        let (url, message) = {
            let output = lock(&output);
            // Only the device-code CLIs print a code; a loopback login's
            // output (codex's authorize url) is never scanned for one.
            let code = matches!(harness, HarnessId::Grok | HarnessId::Hermes)
                .then(|| scan_device_code(&output))
                .flatten();
            (scan_url(&output), code)
        };
        let callback_port = url.as_deref().and_then(loopback_port);
        if let (Some(requester), Some(port)) = (&requester, callback_port)
            && !self.inner.callback_routes.is_registered(login_id)
        {
            self.inner
                .callback_routes
                .register(login_id, port, requester, FLOW_TTL);
        }
        Ok(AgentLoginPoll {
                code: None,
            status: AgentLoginStatus::Pending,
            message: message.map(|code| format!("Enter the code {code} when asked.")),
            url,
            callback_port,
        })
    }

    /// Poll an engine-driven sign-in; `None` when `login_id` isn't one. A
    /// page first learned here (Antigravity's) publishes its callback port
    /// for a remote requester before the poll hands the url out.
    fn poll_task_login(&self, login_id: &str) -> Option<AgentLoginPoll> {
        let state = match lock(&self.inner.flows).get(login_id) {
            Some(LoginFlow::Task { state, .. }) => state.clone(),
            _ => return None,
        };
        let poll = {
            let state = lock(&state);
            match &state.outcome {
                None => {
                    let callback_port = state.url.as_deref().and_then(loopback_port);
                    if let (Some(requester), Some(port)) = (&state.requester, callback_port)
                        && !self.inner.callback_routes.is_registered(login_id)
                    {
                        self.inner
                            .callback_routes
                            .register(login_id, port, requester, FLOW_TTL);
                    }
                    return Some(AgentLoginPoll {
                        code: state.code.clone(),
                        status: AgentLoginStatus::Pending,
                        message: state.message.clone(),
                        url: state.url.clone(),
                        callback_port,
                    });
                }
                Some(Ok(())) => AgentLoginPoll {
                code: None,
                    status: AgentLoginStatus::Done,
                    message: None,
                    url: None,
                    callback_port: None,
                },
                Some(Err(message)) => AgentLoginPoll {
                code: None,
                    status: AgentLoginStatus::Error,
                    message: Some(zeron_harness::redact::redact_output(message)),
                    url: None,
                    callback_port: None,
                },
            }
        };
        self.remove_flow(login_id);
        Some(poll)
    }

    /// Replay a sign-in's browser callback that another device caught on its
    /// own loopback (the phone, which can't pipe the connection): one GET of
    /// `path` to the port this login registered for `requester` — only a
    /// live login that device started, only that port, only a plain path.
    /// The CLI (or engine) listening there finishes the login as if the
    /// browser had landed on this computer.
    pub async fn relay_callback(
        &self,
        login_id: &str,
        requester: &str,
        path: &str,
    ) -> Result<RelayedCallback, EngineError> {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
        let port = self
            .inner
            .callback_routes
            .port_for(login_id, requester)
            .map_err(|e| EngineError::Other(e.to_string()))?;
        if !path.starts_with('/')
            || path.len() > 8 * 1024
            || path.chars().any(|c| c.is_whitespace() || c.is_control())
        {
            return Err(EngineError::Other("not a sign-in callback path".into()));
        }
        let connect = async {
            match tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).await {
                Ok(socket) => Ok(socket),
                Err(v4) => tokio::net::TcpStream::connect((std::net::Ipv6Addr::LOCALHOST, port))
                    .await
                    .map_err(|_| v4),
            }
        };
        let exchange = async {
            let mut socket = connect.await?;
            let request = format!(
                "GET {path} HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n"
            );
            socket.write_all(request.as_bytes()).await?;
            let mut response = Vec::new();
            let mut buf = [0u8; 4096];
            while response.len() < 64 * 1024 {
                let read = socket.read(&mut buf).await?;
                if read == 0 {
                    break;
                }
                response.extend_from_slice(&buf[..read]);
                if response.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            Ok::<_, std::io::Error>(response)
        };
        let response = tokio::time::timeout(Duration::from_secs(20), exchange)
            .await
            .map_err(|_| EngineError::Other("the sign-in didn't answer its callback".into()))?
            .map_err(|e| EngineError::Other(format!("couldn't reach the sign-in: {e}")))?;
        let head = String::from_utf8_lossy(&response);
        let status = head
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse::<u16>().ok())
            .unwrap_or(0);
        let location = head.lines().find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.trim()
                .eq_ignore_ascii_case("location")
                .then(|| value.trim().to_owned())
        });
        Ok(RelayedCallback { status, location })
    }

    /// Drop a flow's bookkeeping, and with it any callback route it published.
    fn remove_flow(&self, login_id: &str) -> Option<LoginFlow> {
        self.inner.callback_routes.remove(login_id);
        lock(&self.inner.flows).remove(login_id)
    }

    /// Drop a flow: kill a pending login child (`codex login` holds the fixed
    /// loopback OAuth port; the cursor shim polls Cursor's backend) and
    /// reclaim its throwaway home dir. Idempotent.
    pub fn cancel_login(&self, login_id: &str) {
        let flow = self.remove_flow(login_id);
        match flow {
            Some(LoginFlow::Spawned { child, home, .. }) => {
                if let Some(c) = lock(&child).as_mut() {
                    let _ = c.start_kill();
                }
                let _ = std::fs::remove_dir_all(&home);
            }
            Some(LoginFlow::Task {
                handle, home, harness, ..
            }) => {
                tracing::info!(%login_id, ?harness, "agent sign-in cancelled");
                handle.abort();
                if let Some(home) = home {
                    let _ = std::fs::remove_dir_all(&home);
                }
            }
            _ => {}
        }
    }

    /// Engine shutdown: kill any in-flight login child so an orphan `codex login`
    /// can't survive the restart and brick the next attempt.
    pub fn shutdown(&self) {
        let ids: Vec<String> = lock(&self.inner.flows).keys().cloned().collect();
        for id in ids {
            self.cancel_login(&id);
        }
    }

    /// Lazy TTL sweep (zeron uses a background fiber; native reaps on the next
    /// accounts call — same bound, no standing task).
    fn sweep_flows(&self) {
        let stale: Vec<String> = lock(&self.inner.flows)
            .iter()
            .filter(|(_, f)| f.started_at().elapsed() > FLOW_TTL)
            .map(|(id, _)| id.clone())
            .collect();
        for id in stale {
            self.cancel_login(&id);
        }
    }

    // ── detection ───────────────────────────────────────────────────────────

    /// The live Claude login: `store`'s, or where none is given, the one Claude
    /// Code uses now.
    async fn detect_claude(
        &self,
        store: Option<&ClaudeStore>,
    ) -> (Option<Detected>, Option<String>) {
        let store = store
            .cloned()
            .unwrap_or_else(|| self.inner.config.claude_store());
        let cfg = read_json(&store.config_file);
        let Some(oauth) = cfg.as_ref().and_then(|c| c.get("oauthAccount")).cloned() else {
            // One that is there but can't be read may name an account still. And
            // the Keychain may hold the login still: it isn't asked, as it might
            // ask the user in turn, for an account that is signed out.
            if (cfg.is_some() || !store.config_file.exists()) && store.keychain_service.is_none() {
                self.forget_skipped_claude_login(&store);
            }
            return (None, None);
        };
        let Some(email) = str_field(&oauth, "emailAddress") else {
            return (None, None);
        };
        let account_key = str_field(&oauth, "accountUuid").unwrap_or_else(|| email.clone());
        let (credentials, warning) = self
            .read_claude_credentials_cached(&store, &account_key)
            .await;
        // A read that came with a warning (the Keychain refused or didn't
        // answer) fell back to the credentials file, which may be days stale:
        // never snapshot it as this account's login — switching back to it
        // would install a spent refresh token. The row stays, unswitchable.
        // With another user name's item alone there the file is the live one,
        // and a switch puts an entry before it: saved now, or not at all.
        // Credentials without a login are none to save either.
        let is_live = matches!(warning, None | Some(KeychainWarning::OtherUser));
        let credentials = credentials.filter(|live| is_live && has_claude_login(live));
        if is_live && credentials.is_none() {
            self.forget_skipped_claude_login(&store);
        }
        let user_id = cfg.as_ref().and_then(|c| c.get("userID")).cloned();
        let mut claude_config = serde_json::json!({ "oauthAccount": oauth });
        if let (Some(uid), Some(map)) = (user_id, claude_config.as_object_mut())
            && uid.is_string()
        {
            map.insert("userID".into(), uid);
        }
        (
            Some(Detected {
                account_key,
                profile: SlotProfile {
                    email,
                    display_name: str_field(&oauth, "displayName"),
                    organization: str_field(&oauth, "organizationName"),
                    plan: claude_plan(
                        str_field(&oauth, "organizationType").as_deref(),
                        str_field(&oauth, "organizationRateLimitTier").as_deref(),
                    ),
                    auth_kind: AgentAuthKind::Oauth,
                },
                credentials,
                claude_config: Some(claude_config),
                store_key: None,
                identity_known: true,
            }),
            warning.map(|warning| warning.to_string()),
        )
    }

    async fn detect_antigravity(&self) -> Option<AntigravityLogin> {
        let home = self.inner.config.antigravity_home.as_deref()?;
        detect_antigravity_login(home, self.inner.config.antigravity_keychain).await
    }

    fn detect_codex(&self) -> Option<Detected> {
        read_json(&self.inner.config.codex_auth_file()).and_then(parse_codex_auth)
    }

    /// Codex slots used to be keyed only by `chatgpt_account_id`. Every seat
    /// in a Team workspace shares that id, so move legacy slots to the
    /// user-plus-workspace key returned by [`parse_codex_auth`]. Caller holds
    /// [`Inner::ops`].
    fn migrate_codex_slot_keys(&self) -> Result<(), EngineError> {
        for slot in self.read_slots(HarnessId::Codex) {
            let Some(detected) = parse_codex_auth(slot.credentials.clone()) else {
                continue;
            };
            if detected.account_key == slot.account_key {
                continue;
            }
            let dir = self.slots_dir(HarnessId::Codex)?;
            let id = slot_id_for(HarnessId::Codex, &detected.account_key);
            // If both forms exist, the new-key slot was written after the
            // upgrade and is the authoritative copy.
            if !dir.join(format!("{id}.json")).exists() {
                let mut moved = slot.clone();
                moved.id = id;
                moved.account_key = detected.account_key;
                moved.created_at = Some(slot.created_at.unwrap_or(slot.saved_at));
                self.write_slot(&moved)?;
            }
            remove_if_exists(&dir.join(format!("{}.json", slot.id)))?;
        }
        Ok(())
    }

    fn detect_cursor(&self) -> Option<Detected> {
        read_json(&self.inner.config.cursor_sdk_auth_file).and_then(parse_cursor_auth)
    }

    /// A live cursor login that runs can actually use: present, parseable,
    /// and not past the minted key's expiry.
    fn cursor_live_usable(&self) -> bool {
        read_json(&self.inner.config.cursor_sdk_auth_file)
            .is_some_and(|auth| cursor_key_usable(&auth))
    }

    fn write_cursor_auth(&self, credentials: &serde_json::Value) -> Result<(), EngineError> {
        let file = &self.inner.config.cursor_sdk_auth_file;
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let json = serde_json::to_string_pretty(credentials)
            .map_err(|e| EngineError::Other(format!("serialize cursor auth: {e}")))?;
        write_file_atomic(file, json.as_bytes(), true)
    }

    /// Persist a detected login into its slot (refreshing stored tokens).
    fn snapshot_detected(&self, harness: HarnessId, d: &Detected) -> Result<(), EngineError> {
        let Some(credentials) = &d.credentials else {
            return Ok(());
        };
        let id = slot_id_for(harness, &d.account_key);
        // Signed out but for its name, as a switch that was undone may leave
        // it (`restore_claude_credentials`): a login the slot has is then the
        // only one of this account there is, and a slot without one would be
        // nothing to switch to.
        if harness == HarnessId::ClaudeCode && !has_claude_login(credentials) {
            tracing::warn!(slot = %id, "live Claude credentials hold no login; not saved");
            return Ok(());
        }
        // Another account's login under this one's name: the credentials file's
        // from before a switch, once the Keychain's item is gone, or one that a
        // switch which was undone couldn't take away again. A refresh token is
        // one login's alone, so its own slot says whose it is, and that is
        // remembered until another login is live: the slot may be removed, or
        // signed in to again, while this one stays.
        if harness == HarnessId::ClaudeCode {
            let refresh = claude_refresh_token(credentials);
            let known = refresh.as_deref().is_some_and(|refresh| {
                lock(&self.inner.skipped_claude)
                    .as_ref()
                    .is_some_and(|skipped| skipped.matches(&id, refresh))
            });
            if known {
                tracing::warn!(slot = %id, "live Claude login was another slot's; not saved");
                return Ok(());
            }
            let other = self.read_slots(harness).into_iter().find(|other| {
                other.id != id
                    && refresh.is_some()
                    && claude_refresh_token(&other.credentials) == refresh
            });
            // One account may have two slots, by its email address and by its
            // id. Its login is its own once the other slot is gone.
            let same_account = other.as_ref().is_some_and(|other| {
                claude_same_account(&d.account_key, Some(&d.profile.email), other)
            });
            let skipped = refresh
                .filter(|_| other.is_some() && !same_account)
                .map(|refresh| SkippedClaudeLogin::new(&id, &refresh));
            self.set_skipped_claude_login(skipped);
            if let Some(other) = other {
                tracing::warn!(slot = %id, other = %other.id, "live Claude login is another slot's; not saved");
                return Ok(());
            }
        }
        if harness == HarnessId::ClaudeCode
            && let Some(existing) = self.read_slot(harness, &id)
        {
            // A stale read (a leftover credentials file, a store mid-swap)
            // must never replace a newer pair: the older refresh token is
            // spent, and switching back to this slot would install it.
            if claude_login_is_older(credentials, &existing.credentials) {
                tracing::warn!(slot = %id, "live Claude login is older than its slot; slot kept");
                return Ok(());
            }
        }
        // A store without identity (Devin's bare key) must not overwrite the
        // identity a usage probe already wrote into the slot.
        let profile = match d.identity_known {
            true => d.profile.clone(),
            false => self
                .read_slot(harness, &id)
                .map(|existing| existing.profile)
                .unwrap_or_else(|| d.profile.clone()),
        };
        self.write_slot(&Slot {
            id,
            harness,
            account_key: d.account_key.clone(),
            profile,
            credentials: credentials.clone(),
            claude_config: d.claude_config.clone(),
            saved_at: now_ms(),
            created_at: None,
            store_key: d.store_key.clone(),
        })
    }

    /// Remember `skipped` in place of what was, here and on disk.
    fn set_skipped_claude_login(&self, skipped: Option<SkippedClaudeLogin>) {
        let mut remembered = lock(&self.inner.skipped_claude);
        if *remembered == skipped {
            return;
        }
        let file = self.inner.config.skipped_claude_file();
        let kept = match &skipped {
            Some(skipped) => serde_json::to_vec_pretty(skipped)
                .map_err(|e| EngineError::Other(e.to_string()))
                .and_then(|json| {
                    self.inner.config.private_root()?;
                    write_file_atomic(&file, &json, true)
                }),
            None => remove_if_exists(&file),
        };
        if let Err(err) = kept {
            tracing::warn!(error = %err, "skipped Claude login not kept on disk");
        }
        *remembered = skipped;
    }

    /// No Claude login is live in `store`: forget what was skipped, unless the
    /// credentials file still has one of it, or can't be read. It would be live
    /// again as soon as an account is named.
    fn forget_skipped_claude_login(&self, store: &ClaudeStore) {
        let Some(skipped) = lock(&self.inner.skipped_claude).clone() else {
            return;
        };
        let file = store.creds_file();
        let left = match read_json(&file) {
            Some(credentials) => claude_refresh_token(&credentials)
                .is_some_and(|refresh| skipped.matches(&skipped.slot, &refresh)),
            None => file.exists(),
        };
        if !left {
            self.set_skipped_claude_login(None);
        }
    }

    /// A new sign-in takes the place of `replaced`'s login, or its slot is
    /// removed. That login may be live under another account's name, with no
    /// list to have told. Whether it is isn't asked, as the Keychain might ask
    /// the user in turn: it is skipped there if so, and forgotten by the next
    /// list that finds another live. What is remembered for that account before
    /// is kept beside it, as it may have been seen live. The live account's own
    /// other slot has a login that is its own.
    fn skip_replaced_claude_login(&self, replaced: &Slot) {
        let store = self.inner.config.claude_store();
        let Some((live_key, live_email)) = store.account_identity() else {
            return;
        };
        if claude_same_account(&live_key, live_email.as_deref(), replaced) {
            return;
        }
        let Some(refresh) = claude_refresh_token(&replaced.credentials) else {
            return;
        };
        let live = slot_id_for(HarnessId::ClaudeCode, &live_key);
        let remembered = lock(&self.inner.skipped_claude).clone();
        let skipped = match remembered.filter(|skipped| skipped.slot == live) {
            Some(mut skipped) => {
                skipped.add_refresh(&refresh);
                skipped
            }
            None => SkippedClaudeLogin::new(&live, &refresh),
        };
        self.set_skipped_claude_login(Some(skipped));
    }

    /// One saved slot by id (`None` when missing or unparseable).
    fn read_slot(&self, harness: HarnessId, id: &str) -> Option<Slot> {
        let file = self.slots_dir(harness).ok()?.join(format!("{id}.json"));
        serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()
    }

    // ── Claude credential store (Keychain on macOS, file elsewhere) ─────────

    /// [`Self::read_claude_credentials`], reused for [`CLAUDE_CREDENTIALS_TTL`]
    /// while the live identity (`account_key`, from `~/.claude.json`) and where
    /// the login is kept are unchanged. The page lists twice per open (paint,
    /// then refresh), and each Keychain read spawns `security` twice. Keying on
    /// the identity means a re-login is never paired with the previous login's
    /// secret; activate drops the cache so a swap always snapshots fresh tokens.
    async fn read_claude_credentials_cached(
        &self,
        store: &ClaudeStore,
        account_key: &str,
    ) -> ClaudeRead {
        if let Some(cached) = lock(&self.inner.claude_credentials).as_ref()
            && cached.store == *store
            && cached.account_key == account_key
            && cached.at.elapsed() < CLAUDE_CREDENTIALS_TTL
        {
            return cached.read.clone();
        }
        let read = self.read_claude_credentials(store).await;
        *lock(&self.inner.claude_credentials) = Some(CachedClaudeCredentials {
            store: store.clone(),
            account_key: account_key.to_string(),
            read: read.clone(),
            at: Instant::now(),
        });
        read
    }

    /// Read the live Claude credentials. A warning ⇒ the Keychain holds an item,
    /// or may, that gave no login ([`KeychainWarning`]).
    ///
    /// Same precedence as Claude Code itself (2.1.x secure storage =
    /// keychain-with-plaintext-fallback): the Keychain FIRST, the
    /// `.credentials.json` file only when the Keychain holds nothing. The
    /// file is a fallback Claude Code leaves behind (it is only deleted when
    /// a write migrates an EMPTY Keychain), so a stale one routinely sits
    /// next to the live Keychain login — reading it first captured tokens
    /// that expired days ago, and every usage probe for the active account
    /// came back 401 ("Usage unavailable").
    async fn read_claude_credentials(&self, store: &ClaudeStore) -> ClaudeRead {
        #[cfg(target_os = "macos")]
        if let Some(service) = &store.keychain_service {
            let (creds, warning) = keychain::read_credentials(service).await;
            if creds.is_some() {
                return (creds, None);
            }
            // Denied/unparseable Keychain: Claude Code falls back to the
            // file too, but keep the warning — the file may be stale.
            return (read_json(&store.creds_file()), warning);
        }
        (read_json(&store.creds_file()), None)
    }

    /// Replace the live Claude credentials, and say where they were put.
    async fn write_claude_credentials(
        &self,
        LockedClaude { store, .. }: &LockedClaude,
        credentials: &serde_json::Value,
    ) -> Result<ClaudeCredsTarget, EngineError> {
        #[cfg(target_os = "macos")]
        if let Some(service) = &store.keychain_service {
            // claude-swap's primitive: update the Keychain item in place —
            // wherever Claude Code will READ it (see `read_claude_credentials`):
            // the Keychain whenever it holds an item or no file exists; the
            // file only for a file-only (Keychain-less) login, one that
            // `restore_claude_credentials` had to put there included.
            let found = keychain::lookup(service).await;
            // An item it didn't tell of would shadow the file, and be read
            // again once it does.
            if found == keychain::Lookup::Unknown {
                return Err(EngineError::Other(
                    "macOS Keychain didn't answer for the Claude Code login, so it can't be \
                     changed here and was left as it was. Unlock your login Keychain and answer \
                     any prompt it shows, then try again."
                        .into(),
                ));
            }
            let has_item = found == keychain::Lookup::Present;
            if has_item || !store.creds_file().exists() {
                match keychain::write_credentials(service, credentials).await {
                    Ok(()) => return Ok(ClaudeCredsTarget::Keychain),
                    // Claude Code's own fallback when the Keychain can't be
                    // used (no item it can see, writes refused — e.g. an
                    // engine outside the login session): the plaintext file,
                    // which it reads whenever the Keychain holds nothing. A
                    // failed write must not leave the CLI signed out.
                    Err(err) if !has_item => {
                        tracing::warn!(error = %err, "Keychain write failed; using Claude Code's credentials file");
                    }
                    // An item we can't update would shadow the file (the
                    // Keychain is read first): say how to recover.
                    Err(err) => {
                        return Err(EngineError::Other(format!(
                            "macOS Keychain wouldn't update the Claude Code login, so it can't \
                             be switched here. Run `claude` in a terminal and sign in with \
                             /login, then refresh. ({err})"
                        )));
                    }
                }
            }
        }
        write_claude_creds_file(store, credentials)?;
        Ok(ClaudeCredsTarget::File)
    }

    /// Undo [`Self::write_claude_credentials`] where it found no login: what it
    /// made in the Keychain goes, and any file, though the Keychain refuses.
    async fn remove_claude_credentials(
        &self,
        LockedClaude { store, .. }: &LockedClaude,
    ) -> Result<(), ClaudeLeft> {
        #[cfg(target_os = "macos")]
        let item = match &store.keychain_service {
            Some(service) => keychain::delete_credentials(service)
                .await
                .map_err(ClaudeLeft::in_keychain),
            None => Ok(()),
        };
        #[cfg(not(target_os = "macos"))]
        let item: Result<(), ClaudeLeft> = Ok(());
        let file =
            remove_if_exists(&store.creds_file()).map_err(|err| ClaudeLeft::in_file(store, err));
        match (item, file) {
            (Err(item), Err(file)) => Err(item.and(file)),
            (item, file) => item.and(file),
        }
    }

    // ── slot files ──────────────────────────────────────────────────────────

    fn slots_dir(&self, harness: HarnessId) -> Result<PathBuf, EngineError> {
        let dir = self
            .inner
            .config
            .private_root()?
            .join(harness_slug(harness));
        private_dir(&dir)?;
        Ok(dir)
    }

    fn read_slots(&self, harness: HarnessId) -> Vec<Slot> {
        let Ok(dir) = self.slots_dir(harness) else {
            return Vec::new();
        };
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return Vec::new();
        };
        let mut slots: Vec<Slot> = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            // One malformed slot file must skip THAT slot, not brick the page.
            if let Some(slot) = std::fs::read_to_string(&path)
                .ok()
                .and_then(|raw| serde_json::from_str::<Slot>(&raw).ok())
            {
                slots.push(slot);
            }
        }
        // Creation order — stable across switches (saved_at churns on every
        // auto-snapshot; created_at never does). Slot id breaks creation-time
        // ties: two logins saved in the same millisecond otherwise land in
        // read_dir order, which is filesystem-arbitrary for UUID-named files
        // and reshuffles the page between restarts (issue #161).
        slots.sort_by(|a, b| {
            (a.created_at.unwrap_or(a.saved_at), &a.id)
                .cmp(&(b.created_at.unwrap_or(b.saved_at), &b.id))
        });
        slots
    }

    fn write_slot(&self, slot: &Slot) -> Result<(), EngineError> {
        let file = self
            .slots_dir(slot.harness)?
            .join(format!("{}.json", slot.id));
        let existing: Option<Slot> = std::fs::read_to_string(&file)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok());
        let mut full = slot.clone();
        full.created_at = existing
            .and_then(|e| e.created_at.or(Some(e.saved_at)))
            .or(slot.created_at)
            .or_else(|| {
                // A brand-new slot: stamp it strictly after every sibling, so
                // two logins inside the same millisecond still list in the
                // order they were saved (creation order is the page's sort
                // key; ms-resolution ties otherwise fall to read_dir order).
                let floor = self
                    .read_slots(slot.harness)
                    .iter()
                    .map(|s| s.created_at.unwrap_or(s.saved_at))
                    .max()
                    .map(|newest| newest + 1)
                    .unwrap_or(slot.saved_at);
                Some(floor.max(slot.saved_at))
            });
        let json = serde_json::to_string_pretty(&full)
            .map_err(|e| EngineError::Other(format!("serialize slot: {e}")))?;
        // Atomic + 0600 from birth: tokens must never be world-readable, and a
        // crash mid-write must never leave torn JSON.
        write_file_atomic(&file, json.as_bytes(), true)
    }

    // ── remaining usage ─────────────────────────────────────────────────────

    /// Probe every due account concurrently and fold the outcomes into the
    /// usage cache (then disk). Accounts inside a backoff window, probed a
    /// moment ago, or already being probed by an overlapping list are left
    /// alone — they keep serving their last known usage.
    async fn refresh_usage(&self, targets: &[(HarnessId, &Slot, bool)]) {
        let now = now_ms();
        let mut probes = Vec::new();
        let mut claimed = Vec::new();
        {
            let usage = lock(&self.inner.usage);
            let mut inflight = lock(&self.inner.inflight_probes);
            for &(harness, slot, active) in targets {
                // Muse reports its usage from runs (`record_muse_usage`); a
                // probe's fresh host has observed none.
                if harness == HarnessId::Muse {
                    continue;
                }
                let key = usage_key(harness, &slot.account_key);
                let credentials = credentials_fingerprint(&slot.credentials);
                if let Some(entry) = usage.get(&key)
                    && !entry.probe_due(&credentials, now)
                {
                    tracing::debug!(
                        provider = harness_slug(harness),
                        slot = %slot.id,
                        retry_at = ?entry.retry_at,
                        "usage probe skipped (backoff or fresh)"
                    );
                    continue;
                }
                if !inflight.insert(key.clone()) {
                    continue;
                }
                claimed.push(key.clone());
                probes.push(async move {
                    let result = self.probe_usage(harness, slot, active).await;
                    (key, credentials, result)
                });
            }
        }
        let _release = InflightGuard {
            set: &self.inner.inflight_probes,
            keys: claimed,
        };
        if probes.is_empty() {
            return;
        }
        let results = futures::future::join_all(probes).await;
        let now = now_ms();
        let mut usage = lock(&self.inner.usage);
        for (key, credentials, result) in results {
            usage
                .entry(key)
                .or_default()
                .record(result, credentials, now);
        }
        // Drop entries for accounts that no longer have a slot (forgotten).
        let live: std::collections::HashSet<String> = targets
            .iter()
            .map(|(harness, slot, _)| usage_key(*harness, &slot.account_key))
            .collect();
        usage.retain(|key, _| live.contains(key));
        // Persist under the lock: overlapping lists must not interleave
        // writes of the same file.
        self.persist_usage(&usage);
    }

    /// Write the usage cache; the caller holds [`Inner::usage`].
    fn persist_usage(&self, usage: &HashMap<String, UsageEntry>) {
        let file = UsageCacheFile {
            entries: usage.clone(),
        };
        let persisted = serde_json::to_vec_pretty(&file)
            .map_err(|e| EngineError::Other(e.to_string()))
            .and_then(|json| {
                self.inner.config.private_root()?;
                write_file_atomic(&self.inner.config.usage_cache_file(), &json, true)
            });
        if let Err(err) = persisted {
            tracing::warn!(error = %err, "agent usage cache write failed");
        }
    }

    /// One account's probe. Never touches the cache (see [`Self::refresh_usage`]).
    async fn probe_usage(
        &self,
        harness: HarnessId,
        slot: &Slot,
        is_active: bool,
    ) -> Result<UsageSnapshot, ProbeError> {
        let result = match harness {
            HarnessId::ClaudeCode => self.claude_usage(slot, is_active).await,
            HarnessId::Codex => self.codex_usage(slot).await,
            HarnessId::Cursor => self.cursor_usage(slot).await,
            HarnessId::Grok => self.grok_usage(slot, is_active).await,
            HarnessId::Devin => self.devin_usage(slot).await,
            HarnessId::Opencode | HarnessId::Pi | HarnessId::Hermes => {
                self.keyed_usage(harness, slot).await
            }
            _ => Err(ProbeError::NoCredentials {
                why: NoCredentials::Missing,
            }),
        };
        if let Err(error) = &result {
            // Expected, quiet outcomes (API-key logins have no windows).
            if !matches!(error, ProbeError::NoCredentials { .. }) {
                tracing::warn!(
                    provider = harness_slug(harness),
                    slot = %slot.id,
                    active = is_active,
                    class = error.class(),
                    status = ?error.status(),
                    backoff_s = error.backoff().as_secs(),
                    "agent usage unavailable"
                );
            }
        }
        result
    }

    async fn claude_usage(
        &self,
        slot: &Slot,
        is_active: bool,
    ) -> Result<UsageSnapshot, ProbeError> {
        let missing = ProbeError::NoCredentials {
            why: NoCredentials::Missing,
        };
        let oauth = slot
            .credentials
            .get("claudeAiOauth")
            .ok_or(missing.clone())?;
        let access_token = str_field(oauth, "accessToken").ok_or(missing)?;
        match self.claude_usage_request(&access_token).await {
            // The stored expiry metadata can lie (a Claude Code regression
            // wrote `expiresAt: 0` for fresh logins), so probe with the
            // stored token first and rotate the slot-owned pair only after
            // the endpoint actually REJECTED it (401/403) — a 429 or 5xx says
            // nothing about the token, and a refresh there would burn a
            // single-use refresh token for nothing. The active login is never
            // rotated: the running CLI may hold its single-use refresh token.
            Err(ProbeError::Unauthorized { status })
                if !is_active
                    && self.inner.endpoints.allow_slot_refresh
                    && self.claude_slot_is_not_live(slot).await =>
            {
                match self.refresh_claude_slot(slot).await? {
                    Some(fresh) => self.claude_usage_request(&fresh).await,
                    // Refresh in flight elsewhere (single-flight) — report
                    // the original rejection; the next probe sees the result.
                    None => Err(ProbeError::Unauthorized { status }),
                }
            }
            result => result,
        }
    }

    /// One usage probe: GET the endpoint and parse windows.
    async fn claude_usage_request(&self, access_token: &str) -> Result<UsageSnapshot, ProbeError> {
        let body = probe_json(
            "claude-code",
            "usage",
            self.inner
                .http
                .get(&self.inner.endpoints.claude_usage)
                .bearer_auth(access_token)
                .header("anthropic-beta", "oauth-2025-04-20")
                .header("Content-Type", "application/json"),
        )
        .await?;
        claude_usage_windows(&body).ok_or_else(|| schema_error("claude-code", &body))
    }

    async fn codex_usage(&self, slot: &Slot) -> Result<UsageSnapshot, ProbeError> {
        // api-key mode has no ChatGPT rate windows.
        let Some(tokens) = slot.credentials.get("tokens") else {
            return Err(ProbeError::NoCredentials {
                why: if str_field(&slot.credentials, "OPENAI_API_KEY").is_some() {
                    NoCredentials::ApiKey
                } else {
                    NoCredentials::Missing
                },
            });
        };
        let access_token = str_field(tokens, "access_token").ok_or(ProbeError::NoCredentials {
            why: NoCredentials::Missing,
        })?;
        let body = probe_json(
            "codex",
            "usage",
            self.inner
                .http
                .get(&self.inner.endpoints.codex_usage)
                .bearer_auth(&access_token)
                .header(
                    "chatgpt-account-id",
                    str_field(tokens, "account_id").unwrap_or_default(),
                ),
        )
        .await?;
        if let Some(account_id) = str_field(&body, "account_id")
            && account_id != codex_workspace(&slot.account_key)
        {
            return Err(ProbeError::NoCredentials {
                why: NoCredentials::Missing,
            });
        }
        let reset_count = body
            .pointer("/rate_limit_reset_credits/available_count")
            .and_then(|count| count.as_u64());
        let codex_reset_credits = match reset_count {
            Some(0) => Some(CodexResetCredits {
                available_count: 0,
                credits: Vec::new(),
            }),
            _ => self.codex_reset_credits(slot).await.ok(),
        };
        // an exhausted account can report no windows yet still hold banked resets
        let mut snapshot = codex_usage_snapshot(&body)
            .or_else(|| {
                codex_reset_credits.is_some().then(|| UsageSnapshot {
                    plan_label: codex_plan(str_field(&body, "plan_type").as_deref()),
                    ..Default::default()
                })
            })
            .ok_or_else(|| schema_error("codex", &body))?;
        snapshot.codex_reset_credits = codex_reset_credits;
        Ok(snapshot)
    }

    async fn codex_reset_credits(&self, slot: &Slot) -> Result<CodexResetCredits, ProbeError> {
        let (access_token, account_id) =
            codex_slot_auth(slot).map_err(|_| ProbeError::NoCredentials {
                why: NoCredentials::Missing,
            })?;
        let body = probe_json(
            "codex",
            "reset-credits",
            self.inner
                .http
                .get(&self.inner.endpoints.codex_reset_credits)
                .bearer_auth(access_token)
                .header("chatgpt-account-id", account_id),
        )
        .await?;
        parse_codex_reset_credits(&body).ok_or_else(|| schema_error("codex", &body))
    }

    pub async fn consume_codex_reset_credit(
        &self,
        account_id: &str,
        credit_id: &str,
        idempotency_key: &str,
    ) -> Result<CodexResetOutcome, EngineError> {
        if credit_id.is_empty() || idempotency_key.is_empty() {
            return Err(EngineError::Other("Select a reset and try again.".into()));
        }
        if let Some(detected) = self.detect_codex() {
            self.snapshot_detected(HarnessId::Codex, &detected)?;
        }
        let slot = self
            .read_slots(HarnessId::Codex)
            .into_iter()
            .find(|slot| slot.id == account_id)
            .ok_or_else(|| EngineError::Other("This Codex account is no longer saved.".into()))?;
        let (access_token, provider_account_id) = codex_slot_auth(&slot)?;
        let usage: serde_json::Value = self
            .inner
            .http
            .get(&self.inner.endpoints.codex_usage)
            .bearer_auth(access_token)
            .header("chatgpt-account-id", provider_account_id)
            .send()
            .await
            .map_err(|e| EngineError::Other(format!("Could not verify Codex account: {e}")))?
            .error_for_status()
            .map_err(|e| EngineError::Other(format!("Could not verify Codex account: {e}")))?
            .json()
            .await
            .map_err(|e| EngineError::Other(format!("Could not read Codex account: {e}")))?;
        if str_field(&usage, "account_id").as_deref() != Some(provider_account_id) {
            return Err(EngineError::Other(
                "Codex returned a different account. Refresh Accounts and try again.".into(),
            ));
        }
        let body: serde_json::Value = self
            .inner
            .http
            .post(&self.inner.endpoints.codex_consume_reset)
            .bearer_auth(access_token)
            .header("chatgpt-account-id", provider_account_id)
            .json(&serde_json::json!({
                "redeem_request_id": idempotency_key,
                "credit_id": credit_id,
            }))
            .send()
            .await
            .map_err(|e| EngineError::Other(format!("Could not use Codex reset: {e}")))?
            .error_for_status()
            .map_err(|e| EngineError::Other(format!("Could not use Codex reset: {e}")))?
            .json()
            .await
            .map_err(|e| EngineError::Other(format!("Could not read Codex reset result: {e}")))?;
        let outcome = str_field(&body, "code")
            .ok_or_else(|| EngineError::Other("Codex returned an unknown reset result.".into()))?;
        if outcome == "reset" || outcome == "already_redeemed" {
            // keep the last known meters on screen but let the next forced list re-probe at once
            let key = usage_key(HarnessId::Codex, &slot.account_key);
            if let Some(entry) = lock(&self.inner.usage).get_mut(&key) {
                entry.checked_at = 0;
                entry.retry_at = None;
            }
        }
        Ok(CodexResetOutcome { outcome })
    }

    async fn cursor_usage(&self, slot: &Slot) -> Result<UsageSnapshot, ProbeError> {
        // The SDK key tracks identity/expiry but has no quota view — the
        // account numbers live on the dashboard API the Cursor app itself
        // calls, reachable with a session minted from the key.
        let api_key = str_field(&slot.credentials, "apiKey").ok_or(ProbeError::NoCredentials {
            why: NoCredentials::Missing,
        })?;
        if !cursor_key_usable(&slot.credentials) {
            return Err(ProbeError::NoCredentials {
                why: NoCredentials::KeyExpired,
            });
        }
        let backend = str_field(&slot.credentials, "backendUrl")
            .unwrap_or_else(|| CURSOR_DEFAULT_BACKEND.to_string())
            .trim_end_matches('/')
            .to_string();
        let session = probe_json(
            "cursor",
            "exchange",
            self.inner
                .http
                .post(format!("{backend}/auth/exchange_user_api_key"))
                .bearer_auth(api_key)
                .json(&serde_json::json!({})),
        )
        .await?;
        let access_token =
            str_field(&session, "accessToken").ok_or_else(|| schema_error("cursor", &session))?;
        let body = probe_json(
            "cursor",
            "usage",
            self.inner
                .http
                .post(format!("{backend}/{CURSOR_CURRENT_PERIOD_USAGE}"))
                .bearer_auth(&access_token)
                .header("Connect-Protocol-Version", "1")
                .json(&serde_json::json!({})),
        )
        .await?;
        let mut windows = cursor_bucket_windows(&body);
        if windows.is_empty() {
            windows.extend(cursor_usage_window(&body));
        }
        if windows.is_empty() {
            return Err(schema_error("cursor", &body));
        }
        // Best effort: a failed or absent Grok quota never hides the plan meters.
        let sand = probe_json(
            "cursor",
            "grok",
            self.inner
                .http
                .post(format!("{backend}/{CURSOR_SAND_USAGE}"))
                .bearer_auth(&access_token)
                .header("Connect-Protocol-Version", "1")
                .json(&serde_json::json!({})),
        )
        .await
        .ok();
        // Cursor, Grok, Other: the weekly Grok quota sits between the two monthly buckets.
        if let Some(grok) = sand.as_ref().and_then(cursor_grok_window) {
            windows.insert(1.min(windows.len()), grok);
        }
        Ok(UsageSnapshot {
            windows,
            plan_label: None,
            codex_reset_credits: None,
        })
    }

    /// Whether `slot` is provably NOT the grant Claude Code runs on, so zeron
    /// may rotate its refresh token. `is_active` alone isn't proof: it is
    /// false whenever the live identity couldn't be read (`~/.claude.json`
    /// mid-rewrite), and rotating the CLI's own refresh token logs it out.
    async fn claude_slot_is_not_live(&self, slot: &Slot) -> bool {
        let store = self.inner.config.claude_store();
        let cfg = read_json(&store.config_file);
        if cfg.is_none() && store.config_file.exists() {
            return false;
        }
        let live_key = cfg.as_ref().and_then(claude_account_key);
        if live_key.as_deref() == Some(slot.account_key.as_str()) {
            return false;
        }
        let (live, warning) = self
            .read_claude_credentials_cached(&store, live_key.as_deref().unwrap_or_default())
            .await;
        if live.is_none() && warning.is_some() {
            return false;
        }
        live.as_ref()
            .and_then(claude_refresh_token)
            .is_none_or(|live| Some(live) != claude_refresh_token(&slot.credentials))
    }

    /// Refresh a saved Claude slot's expired access token so its usage stays
    /// queryable. NEVER called for the active login. Single-flight per slot:
    /// OAuth refresh tokens are commonly single-use, and a concurrent second
    /// POST of the same one would revoke the family and brick the slot.
    /// `Ok(None)` = another refresh of this slot is already in flight.
    async fn refresh_claude_slot(&self, slot: &Slot) -> Result<Option<String>, ProbeError> {
        if !lock(&self.inner.inflight_refreshes).insert(slot.id.clone()) {
            return Ok(None);
        }
        let _release = InflightGuard {
            set: &self.inner.inflight_refreshes,
            keys: vec![slot.id.clone()],
        };
        self.refresh_claude_slot_once(slot).await.map(Some)
    }

    async fn refresh_claude_slot_once(&self, slot: &Slot) -> Result<String, ProbeError> {
        let missing = ProbeError::NoCredentials {
            why: NoCredentials::Missing,
        };
        let oauth = slot
            .credentials
            .get("claudeAiOauth")
            .ok_or(missing.clone())?
            .clone();
        let refresh_token = str_field(&oauth, "refreshToken").ok_or(missing)?;
        let body = probe_json(
            "claude-code",
            "refresh",
            self.inner
                .http
                .post(&self.inner.endpoints.claude_token)
                .json(&serde_json::json!({
                    "grant_type": "refresh_token",
                    "refresh_token": refresh_token,
                    "client_id": CLAUDE_CLIENT_ID,
                })),
        )
        .await
        .map_err(|error| match error {
            // A refused refresh (400 invalid_grant: revoked/used token) means
            // this login is dead — surface it as a rejection ("Sign in again").
            ProbeError::Http { status, .. } if status == 400 => ProbeError::Unauthorized { status },
            other => other,
        })?;
        let access_token =
            str_field(&body, "access_token").ok_or_else(|| schema_error("claude-code", &body))?;
        let expires_in = body
            .get("expires_in")
            .and_then(|v| v.as_i64())
            .unwrap_or(3600);
        let mut updated = oauth;
        if let Some(map) = updated.as_object_mut() {
            map.insert("accessToken".into(), serde_json::json!(access_token));
            map.insert(
                "refreshToken".into(),
                serde_json::json!(str_field(&body, "refresh_token").unwrap_or(refresh_token)),
            );
            map.insert(
                "expiresAt".into(),
                serde_json::json!(now_ms() + expires_in * 1000),
            );
            // The rotated refresh token's own lifetime: a stale one would read
            // as an expired sign-in to the CLI once this slot is switched to.
            match body
                .get("refresh_token_expires_in")
                .and_then(|v| v.as_i64())
            {
                Some(secs) if secs > 0 => {
                    map.insert(
                        "refreshTokenExpiresAt".into(),
                        serde_json::json!(now_ms() + secs * 1000),
                    );
                }
                _ => {
                    if str_field(&body, "refresh_token").is_some() {
                        map.remove("refreshTokenExpiresAt");
                    }
                }
            }
        }
        let mut refreshed = slot.clone();
        // Keep sibling keys (mcpOAuth, pluginSecrets, …) — rewriting the blob
        // as oauth-only would drop them, and a later activate of this slot
        // would have nothing to merge if live credentials were also empty.
        refreshed.credentials = with_claude_ai_oauth(&slot.credentials, updated);
        refreshed.saved_at = now_ms();
        if let Err(err) = self.write_slot(&refreshed) {
            tracing::warn!(slot = %slot.id, error = %err, "refreshed slot write failed");
        }
        Ok(access_token)
    }
}

// ── macOS Keychain (documented here; compiled only on macOS) ────────────────
//
// Claude Code stores its credentials in the login Keychain under the service
// `Claude Code-credentials` (suffixed per named sign-in folder, see
// `claude_keychain_service`), account = the current username. Reads use
// `security find-generic-password` — two-step (existence probe needs no
// authorization, then `-w` for the secret) so a user denial is distinguishable
// from "not logged in". Writes use `add-generic-password -U` (update in place).
// Every call is bounded at 15s: an unanswered Keychain consent dialog blocks
// `security` INDEFINITELY, and this runs on every list. A read is then left to
// its dialog, whose late "Always Allow" lets the next one through; a write or
// a delete is ended, as it would be made after it was given up on.
#[cfg(target_os = "macos")]
mod keychain {
    use super::*;

    const EXEC_TIMEOUT: Duration = Duration::from_secs(15);
    /// For what is left of a change once `security` has ended, or was killed:
    /// Claude Code's lock is held meanwhile.
    const SETTLE_TIMEOUT: Duration = Duration::from_secs(2);
    /// The most that is read of what it said.
    const SAID_MAX: u64 = 8 * 1024;

    /// Tests stand a fake `security` in (never a real Keychain).
    #[cfg(test)]
    pub(super) static SECURITY_OVERRIDE: std::sync::Mutex<Option<std::path::PathBuf>> =
        std::sync::Mutex::new(None);

    /// Held by a test while it sets [`SECURITY_OVERRIDE`], which is every
    /// test's.
    #[cfg(test)]
    pub(super) static SECURITY_TEST: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// Has a change time out sooner; set and unset as [`SECURITY_OVERRIDE`] is.
    #[cfg(test)]
    pub(super) static CHANGE_TIMEOUT_OVERRIDE: std::sync::Mutex<Option<Duration>> =
        std::sync::Mutex::new(None);

    fn change_timeout() -> Duration {
        #[cfg(test)]
        if let Some(timeout) = *CHANGE_TIMEOUT_OVERRIDE.lock().unwrap() {
            return timeout;
        }
        EXEC_TIMEOUT
    }

    fn security_bin() -> std::path::PathBuf {
        #[cfg(test)]
        if let Some(path) = SECURITY_OVERRIDE.lock().unwrap().clone() {
            return path;
        }
        std::path::PathBuf::from("/usr/bin/security")
    }

    async fn exec(args: &[&str]) -> (bool, String, String) {
        let (code, stdout, stderr) = exec_code(args).await;
        (code == Some(0), stdout, stderr)
    }

    /// [`exec`] with the exit code (`None`: never ran or timed out).
    async fn exec_code(args: &[&str]) -> (Option<i32>, String, String) {
        // A Cloud device never uses a keychain (see `detect`); this also
        // covers lookups that don't go through the config.
        if crate::runner::is_cloud_platform() {
            return (None, String::new(), "a Cloud device has no keychain".into());
        }
        // Absolute path: a PATH-planted `security` must never see secrets.
        let run = tokio::process::Command::new(security_bin())
            .args(args)
            .stdin(std::process::Stdio::null())
            .output();
        match tokio::time::timeout(EXEC_TIMEOUT, run).await {
            Ok(Ok(out)) => (
                out.status.code(),
                String::from_utf8_lossy(&out.stdout).to_string(),
                String::from_utf8_lossy(&out.stderr).to_string(),
            ),
            _ => (None, String::new(), "security timed out".into()),
        }
    }

    /// Run what changes the Keychain: its exit code (`None`: never ran, or was
    /// ended) and what it said. Past its time it is killed, and waited for
    /// ([`SETTLE_TIMEOUT`]), so that a dialog answered later changes nothing: the
    /// caller has by then left the login under the name of the one before.
    /// `security` itself saves the item once the dialog is answered, so none
    /// is saved after it. One that was done just before says so by its code.
    async fn change(args: &[&str]) -> (Option<i32>, String) {
        use tokio::io::AsyncReadExt;
        if crate::runner::is_cloud_platform() {
            return (None, "a Cloud device has no keychain".into());
        }
        let child = tokio::process::Command::new(security_bin())
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            // Nor is it made for a caller that is gone.
            .kill_on_drop(true)
            .spawn();
        let mut child = match child {
            Ok(child) => child,
            Err(err) => return (None, format!("security didn't start: {err}")),
        };
        let timeout = change_timeout();
        let code = |ended: std::io::Result<std::process::ExitStatus>| ended.ok()?.code();
        match tokio::time::timeout(timeout, child.wait()).await {
            Ok(ended) => {
                let mut said = Vec::new();
                if let Some(stderr) = child.stderr.take() {
                    let mut stderr = stderr.take(SAID_MAX);
                    let read = stderr.read_to_end(&mut said);
                    let _ = tokio::time::timeout(SETTLE_TIMEOUT, read).await;
                }
                (code(ended), String::from_utf8_lossy(&said).into_owned())
            }
            Err(_) => {
                let _ = child.start_kill();
                let said = format!("no answer within {} seconds", timeout.as_secs());
                let ended = tokio::time::timeout(SETTLE_TIMEOUT, child.wait()).await;
                (ended.ok().and_then(code), said)
            }
        }
    }

    /// `security`'s exit status for `errSecItemNotFound`.
    const ITEM_NOT_FOUND: i32 = 44;

    /// What a metadata lookup of a Keychain item found.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(super) enum Lookup {
        Present,
        /// The Keychain answered: no such item.
        Absent,
        /// No answer (timed out, refused, no Keychain reachable from this
        /// process) — the item may well exist.
        Unknown,
    }

    pub(super) async fn lookup(service: &str) -> Lookup {
        match exec_code(&["find-generic-password", "-s", service]).await.0 {
            Some(0) => Lookup::Present,
            Some(ITEM_NOT_FOUND) => Lookup::Absent,
            _ => Lookup::Unknown,
        }
    }

    fn account() -> String {
        account_of(std::env::var("USER").ok())
    }

    /// The user name an item is kept under: `user` (`$USER`), or where that
    /// isn't set, as for a service, the system's name for this user. By any
    /// other, this user's own item would be taken for another's.
    pub(super) fn account_of(user: Option<String>) -> String {
        user.filter(|name| !name.is_empty())
            .or_else(system_user_name)
            .unwrap_or_else(|| "unknown".into())
    }

    fn system_user_name() -> Option<String> {
        let mut buffer: Vec<libc::c_char> = vec![0; 4096];
        loop {
            let mut entry = std::mem::MaybeUninit::<libc::passwd>::uninit();
            let mut found = std::ptr::null_mut();
            // SAFETY: `entry`, `buffer` (of the length given) and `found` are
            // this call's own to write; geteuid has no preconditions.
            let status = unsafe {
                libc::getpwuid_r(
                    libc::geteuid(),
                    entry.as_mut_ptr(),
                    buffer.as_mut_ptr(),
                    buffer.len(),
                    &mut found,
                )
            };
            if status == libc::ERANGE && buffer.len() < 1024 * 1024 {
                buffer.resize(buffer.len() * 2, 0);
                continue;
            }
            if status != 0 || found.is_null() {
                return None;
            }
            // SAFETY: `found` is `entry`, filled in, whose name is null or a
            // C string in `buffer`; both are still here.
            let name = unsafe {
                let name = (*found).pw_name;
                if name.is_null() {
                    return None;
                }
                std::ffi::CStr::from_ptr(name)
            };
            let name = name.to_str().ok()?;
            return (!name.is_empty()).then(|| name.to_string());
        }
    }

    /// Whether one account of a shared service has an item (metadata only —
    /// needs no authorization).
    pub(super) async fn has_account_item(service: &str, account: &str) -> bool {
        exec(&["find-generic-password", "-s", service, "-a", account])
            .await
            .0
    }

    /// `(None, None)` only when the Keychain says there is no item; an
    /// unanswered lookup is a warning, never "not logged in" (the caller
    /// would fall back to a possibly stale credentials file as if it were
    /// the live login).
    pub(super) async fn read_credentials(service: &str) -> ClaudeRead {
        match lookup(service).await {
            Lookup::Present => {}
            Lookup::Absent => return (None, None),
            Lookup::Unknown => return (None, Some(KeychainWarning::Unanswered)),
        }
        let (code, stdout, _) = exec_code(&[
            "find-generic-password",
            "-a",
            &account(),
            "-s",
            service,
            "-w",
        ])
        .await;
        match code {
            Some(0) => {}
            // The lookup, which names no user, found another's.
            Some(ITEM_NOT_FOUND) => return (None, Some(KeychainWarning::OtherUser)),
            _ => return (None, Some(KeychainWarning::Denied)),
        }
        match parse_secret(stdout.trim()) {
            Some(creds) => (Some(creds), None),
            None => (None, Some(KeychainWarning::Unparseable)),
        }
    }

    /// The JSON object of a secret as `security -w` prints it: in hex where any
    /// byte of it isn't printable ASCII. An object is never hex itself, and
    /// nothing else is a login: digits alone may be the hex of anything.
    pub(super) fn parse_secret(shown: &str) -> Option<serde_json::Value> {
        let plain = serde_json::from_str(shown).ok();
        if let Some(object) = plain.filter(serde_json::Value::is_object) {
            return Some(object);
        }
        let nibble = |digit: &u8| Some(char::from(*digit).to_digit(16)? as u8);
        let bytes: Option<Vec<u8>> = shown
            .as_bytes()
            .chunks(2)
            .map(|pair| match pair {
                [high, low] => Some((nibble(high)? << 4) | nibble(low)?),
                _ => None,
            })
            .collect();
        let decoded = serde_json::from_slice(&bytes?).ok();
        decoded.filter(serde_json::Value::is_object)
    }

    /// `credentials` as JSON in printable ASCII, so that `security -w` shows it
    /// as it is and not in hex, which Claude Code may not read.
    pub(super) fn printable(credentials: &serde_json::Value) -> String {
        // Compact, so without a line break or a tab between its tokens; those
        // within a string are escaped already.
        let json = credentials.to_string();
        let mut out = String::with_capacity(json.len());
        for c in json.chars() {
            if c < '\u{7f}' {
                out.push(c);
            } else {
                // Only ever within a string, where an escape is the same.
                for unit in c.encode_utf16(&mut [0; 2]) {
                    out.push_str(&format!("\\u{unit:04x}"));
                }
            }
        }
        out
    }

    pub(super) async fn write_credentials(
        service: &str,
        credentials: &serde_json::Value,
    ) -> Result<(), EngineError> {
        let (code, stderr) = change(&[
            "add-generic-password",
            "-U",
            "-a",
            &account(),
            "-s",
            service,
            "-w",
            &printable(credentials),
        ])
        .await;
        if code == Some(0) {
            Ok(())
        } else {
            Err(EngineError::Other(format!(
                "Keychain write failed: {}",
                if stderr.trim().is_empty() {
                    "unknown error"
                } else {
                    stderr.trim()
                }
            )))
        }
    }

    /// Delete the item [`write_credentials`] makes; none there is as good.
    pub(super) async fn delete_credentials(service: &str) -> Result<(), EngineError> {
        let account = account();
        let args = ["delete-generic-password", "-a", &account, "-s", service];
        match change(&args).await {
            (Some(0 | ITEM_NOT_FOUND), _) => Ok(()),
            (_, stderr) => Err(EngineError::Other(format!(
                "Keychain delete failed: {}",
                if stderr.trim().is_empty() {
                    "unknown error"
                } else {
                    stderr.trim()
                }
            ))),
        }
    }
}

// ── Antigravity ─────────────────────────────────────────────────────────────

/// Antigravity's live login, as far as zeron can see it without its secret.
#[derive(Debug, Clone, PartialEq, Eq)]
struct AntigravityLogin {
    /// The canonical auth method (`oauth-personal`, `oauth-business`, …).
    method: String,
}

impl AntigravityLogin {
    /// The account row. The token blob holds no identity (the server looks
    /// the email up per session and keeps it in memory), so the row names
    /// the kind of login instead of an address.
    fn account(&self) -> AgentAccount {
        let (label, plan, kind) = match self.method.as_str() {
            "oauth-personal" => ("Google account", None, AgentAuthKind::Oauth),
            "oauth-business" => (
                "Google account",
                Some("Gemini Enterprise"),
                AgentAuthKind::Oauth,
            ),
            "gemini-api-key" => ("Gemini API key", None, AgentAuthKind::ApiKey),
            "agent-platform" => (
                "Google Cloud",
                Some("Agent Platform"),
                AgentAuthKind::ApiKey,
            ),
            other => (other, None, AgentAuthKind::Oauth),
        };
        AgentAccount {
            id: slot_id_for(HarnessId::Antigravity, &self.method),
            harness: HarnessId::Antigravity,
            email: None,
            plan_label: plan.map(str::to_string),
            active: true,
            usage_windows: Vec::new(),
            codex_reset_credits: None,
            usage_fetched_at: None,
            usage_error: None,
            display_name: Some(label.to_string()),
            organization: None,
            auth_kind: Some(kind),
            switchable: false,
            saved_at: None,
            provider: None,
        }
    }
}

/// Where an Antigravity sign-in run with `env` saves its login, and whether
/// its Keychain item counts: a `GEMINI_HOME` in `env` is the home (else the
/// engine's own), and with `SSH_CONNECTION` or `AGY_ACP_FORCE_FILE_STORAGE`
/// set there agy keeps its token in a file under that home, so the Keychain
/// (shared by every home) is left out of the look.
fn antigravity_login_home(
    own: Option<&Path>,
    keychain: bool,
    env: &std::collections::BTreeMap<String, String>,
) -> (Option<PathBuf>, bool) {
    let given = |key: &str| env.get(key).map(String::as_str).filter(|value| !value.is_empty());
    let home = given("GEMINI_HOME")
        .map(PathBuf::from)
        .or_else(|| own.map(Path::to_path_buf));
    let files_only = given("SSH_CONNECTION").is_some()
        || given("AGY_ACP_FORCE_FILE_STORAGE").is_some_and(|value| matches!(value, "1" | "true"));
    (home, keychain && !files_only)
}

/// Detect Antigravity's login under `home` without reading any secret: the
/// method its server saves on every successful sign-in (`settings.json`
/// `auth.type`), and for Google sign-ins the PRESENCE of the token it stores —
/// a Keychain item (`gemini` / `antigravity-acp[-business]`, metadata only)
/// or its file fallback. Key-based methods keep the key in the environment,
/// so the saved method is all there is. A first run saves no method; its
/// default is the personal Google sign-in.
async fn detect_antigravity_login(home: &Path, keychain: bool) -> Option<AntigravityLogin> {
    let method = zeron_harness::acp::antigravity_saved_auth_method(home)
        .unwrap_or_else(|| "oauth-personal".into());
    let token = match method.as_str() {
        "oauth-personal" => Some(("acp_token.json", "antigravity-acp")),
        "oauth-business" => Some(("acp_business_token.json", "antigravity-acp-business")),
        _ => None,
    };
    if let Some((file, account)) = token
        && !home.join("antigravity-acp").join(file).is_file()
        && !(keychain && antigravity_keychain_item(account).await)
    {
        return None;
    }
    Some(AntigravityLogin { method })
}

#[cfg(target_os = "macos")]
async fn antigravity_keychain_item(account: &str) -> bool {
    keychain::has_account_item("gemini", account).await
}

#[cfg(not(target_os = "macos"))]
async fn antigravity_keychain_item(_account: &str) -> bool {
    false
}

// ── helpers ─────────────────────────────────────────────────────────────────

/// The upstream group a row belongs to (`AgentAccount::provider`): only
/// agents that keep one login PER model provider have one. (Grok slots also
/// carry a store key — the issuer entry they swap — but one Grok login is
/// live at a time, so its rows form a single group.)
fn provider_group(harness: HarnessId, store_key: Option<&str>) -> Option<String> {
    matches!(
        harness,
        HarnessId::Opencode | HarnessId::Pi | HarnessId::Hermes
    )
    .then(|| store_key.map(str::to_string))
    .flatten()
}

fn harness_slug(harness: HarnessId) -> &'static str {
    match harness {
        HarnessId::ClaudeCode => "claude-code",
        HarnessId::Codex => "codex",
        HarnessId::CodexSecurity => "codex-security",
        HarnessId::Cursor => "cursor",
        HarnessId::Devin => "devin",
        HarnessId::Grok => "grok",
        HarnessId::Hermes => "hermes",
        HarnessId::Fx => "fx",
        HarnessId::Pi => "pi",
        HarnessId::Opencode => "opencode",
        HarnessId::Antigravity => "antigravity",
        HarnessId::Muse => "muse",
        HarnessId::Mock => "mock",
        HarnessId::Registry(agent) => agent.slug(),
    }
}

fn read_json(file: &Path) -> Option<serde_json::Value> {
    let raw = std::fs::read_to_string(file).ok()?;
    serde_json::from_str(&raw)
        .ok()
        .filter(serde_json::Value::is_object)
}

fn str_field(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Decode a JWT payload without verifying — we only mine identity claims from a
/// token the user's own CLI already trusts.
fn jwt_claims(jwt: &str) -> Option<serde_json::Value> {
    let payload = jwt.split('.').nth(1)?;
    let bytes = BASE64_URL
        .decode(payload)
        .or_else(|_| BASE64.decode(payload))
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn slot_id_for(harness: HarnessId, account_key: &str) -> String {
    let digest = Sha256::digest(format!("{}:{account_key}", harness_slug(harness)).as_bytes());
    crate::repos::hex(&digest)[..16].to_string()
}

/// Pretty plan label from Claude's org type + rate-limit tier ("Max 20×").
fn claude_plan(org_type: Option<&str>, tier: Option<&str>) -> Option<String> {
    let base = match org_type {
        Some("claude_max") => "Max",
        Some("claude_pro") => "Pro",
        Some("claude_team") => "Team",
        Some("claude_enterprise") => "Enterprise",
        _ => return None,
    };
    // "…_20x" style tiers carry a multiplier suffix.
    let mult = tier.and_then(|t| {
        let stem = t.strip_suffix('x')?;
        let digits: String = stem
            .chars()
            .rev()
            .take_while(char::is_ascii_digit)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        let preceded = stem.len() > digits.len()
            && stem.as_bytes().get(stem.len() - digits.len() - 1) == Some(&b'_');
        (!digits.is_empty() && preceded).then_some(digits)
    });
    Some(match mult {
        Some(mult) => format!("{base} {mult}×"),
        None => base.to_string(),
    })
}

fn codex_plan(plan: Option<&str>) -> Option<String> {
    zeron_proto::plan_usage::codex_plan(plan)
}

/// Meter label for a Codex rate-limit window from its `limit_window_seconds`:
/// the free tier's window is a 30-day month (2_592_000s), Plus runs a 5-hour
/// primary (~18_000s) with a weekly secondary (604_800s). A bare "> 1 day =
/// week" rule mislabeled the monthly window "Week"; thresholds in seconds
/// leave the middle gaps to the nearest label rather than guessing a plan.
#[cfg(test)]
fn codex_window_label(span_seconds: i64) -> &'static str {
    zeron_proto::plan_usage::codex_window_label(span_seconds)
}

/// Compose a target Claude login with the machine's current shared fields.
///
/// `claudeAiOauth` (and any other slot-owned sibling, including
/// `trustedDeviceToken`) come from `target`. Allowlisted shared keys come
/// from `live`, presence and absence alike — a key the live blob no longer
/// holds is not resurrected from the slot. When there is no live JSON object
/// (or the target is not a Claude OAuth blob), `target` is returned unchanged.
fn compose_claude_credentials(
    target: &serde_json::Value,
    live: Option<&serde_json::Value>,
) -> serde_json::Value {
    let Some(live_obj) = live.and_then(|v| v.as_object()) else {
        return target.clone();
    };
    let Some(target_obj) = target.as_object() else {
        return target.clone();
    };
    if !target_obj.contains_key("claudeAiOauth") {
        return target.clone();
    }
    let unrecognized: Vec<&str> = live_obj
        .keys()
        .map(String::as_str)
        .filter(|key| {
            *key != "claudeAiOauth"
                && *key != "trustedDeviceToken"
                && !CLAUDE_SHARED_CREDENTIAL_KEYS.contains(key)
        })
        .collect();
    if !unrecognized.is_empty() {
        tracing::debug!(
            keys = ?unrecognized,
            "live Claude credentials have sibling keys we don't recognize; treating them as slot-owned"
        );
    }
    let mut composed = serde_json::Map::new();
    for (key, value) in target_obj {
        if !CLAUDE_SHARED_CREDENTIAL_KEYS.contains(&key.as_str()) {
            composed.insert(key.clone(), value.clone());
        }
    }
    for key in CLAUDE_SHARED_CREDENTIAL_KEYS {
        if let Some(value) = live_obj.get(*key) {
            composed.insert((*key).to_string(), value.clone());
        }
    }
    serde_json::Value::Object(composed)
}

/// Whether Claude credentials hold an account's login, and not only what else
/// is kept beside it (MCP and plugin OAuth).
fn has_claude_login(credentials: &serde_json::Value) -> bool {
    credentials
        .get("claudeAiOauth")
        .is_some_and(serde_json::Value::is_object)
}

/// The refresh token of the account login in Claude credentials.
fn claude_refresh_token(credentials: &serde_json::Value) -> Option<String> {
    str_field(credentials.get("claudeAiOauth")?, "refreshToken")
}

/// Whether `candidate`'s Claude.ai token pair is an OLDER rotation than
/// `saved`'s: a different refresh token whose access token expires earlier.
/// Unknown expiries (a CLI regression wrote `expiresAt: 0`/null) never
/// count as older.
fn claude_login_is_older(candidate: &serde_json::Value, saved: &serde_json::Value) -> bool {
    let pair = |creds: &serde_json::Value| {
        let refresh = claude_refresh_token(creds)?;
        let expires = creds
            .get("claudeAiOauth")?
            .get("expiresAt")
            .and_then(|v| v.as_i64())
            .filter(|ms| *ms > 0)?;
        Some((refresh, expires))
    };
    match (pair(candidate), pair(saved)) {
        (Some((cand_refresh, cand_expires)), Some((saved_refresh, saved_expires))) => {
            cand_refresh != saved_refresh && cand_expires < saved_expires
        }
        _ => false,
    }
}

/// Replace `claudeAiOauth` without dropping sibling keys on the same blob.
fn with_claude_ai_oauth(
    credentials: &serde_json::Value,
    oauth: serde_json::Value,
) -> serde_json::Value {
    let mut creds = credentials.clone();
    match creds.as_object_mut() {
        Some(map) => {
            map.insert("claudeAiOauth".into(), oauth);
            creds
        }
        None => serde_json::json!({ "claudeAiOauth": oauth }),
    }
}

/// Parse a codex `auth.json` (the live one or a fresh login's).
fn parse_codex_auth(auth: serde_json::Value) -> Option<Detected> {
    if let Some(id_token) = auth
        .get("tokens")
        .and_then(|t| t.get("id_token"))
        .and_then(|v| v.as_str())
    {
        let claims = jwt_claims(id_token).unwrap_or_else(|| serde_json::json!({}));
        let oa = claims
            .get("https://api.openai.com/auth")
            .cloned()
            .unwrap_or_default();
        let email = str_field(&claims, "email")?;
        // Team seats share a workspace id. Include the user id so one
        // teammate's login cannot collide with, or be mistaken for, another's.
        let workspace = str_field(&oa, "chatgpt_account_id");
        let user = str_field(&oa, "chatgpt_user_id").or_else(|| str_field(&oa, "user_id"));
        let account_key = match (user, workspace) {
            (Some(user), Some(workspace)) => format!("{user}::{workspace}"),
            (None, Some(workspace)) => workspace,
            _ => email.clone(),
        };
        return Some(Detected {
            account_key,
            profile: SlotProfile {
                email,
                display_name: str_field(&claims, "name"),
                organization: None,
                plan: codex_plan(str_field(&oa, "chatgpt_plan_type").as_deref()),
                auth_kind: AgentAuthKind::Oauth,
            },
            credentials: Some(auth),
            claude_config: None,
            store_key: None,
            identity_known: true,
        });
    }
    let api_key = str_field(&auth, "OPENAI_API_KEY")?;
    let digest = Sha256::digest(api_key.as_bytes());
    let tail: String = api_key
        .chars()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    Some(Detected {
        account_key: format!("api-key:{}", &crate::repos::hex(&digest)[..12]),
        profile: SlotProfile {
            email: format!("API key ·…{tail}"),
            display_name: None,
            organization: None,
            plan: Some("API key".into()),
            auth_kind: AgentAuthKind::ApiKey,
        },
        credentials: Some(auth),
        claude_config: None,
        store_key: None,
        identity_known: true,
    })
}

// account keys put the user id before "::" so team seats sharing a workspace
// stay distinct (`parse_codex_auth`), but openai only ever reports the workspace
fn codex_workspace(account_key: &str) -> &str {
    account_key
        .rsplit_once("::")
        .map_or(account_key, |(_, workspace)| workspace)
}

fn codex_slot_auth(slot: &Slot) -> Result<(&str, &str), EngineError> {
    let detected = parse_codex_auth(slot.credentials.clone())
        .ok_or_else(|| EngineError::Other("This Codex login needs to be refreshed.".into()))?;
    let tokens = slot.credentials.get("tokens");
    let account_id = tokens
        .and_then(|tokens| tokens.get("account_id"))
        .and_then(|v| v.as_str());
    let access_token = tokens
        .and_then(|tokens| tokens.get("access_token"))
        .and_then(|v| v.as_str());
    match (account_id, access_token) {
        (Some(account_id), Some(access_token))
            if !access_token.is_empty()
                && account_id == codex_workspace(&slot.account_key)
                && detected.account_key == slot.account_key =>
        {
            Ok((access_token, account_id))
        }
        _ => Err(EngineError::Other(
            "This Codex login could not be verified for reset redemption.".into(),
        )),
    }
}

fn parse_codex_reset_credits(body: &serde_json::Value) -> Option<CodexResetCredits> {
    let credits = body
        .get("credits")?
        .as_array()?
        .iter()
        .filter(|credit| {
            credit.get("status").and_then(|v| v.as_str()) == Some("available")
                && credit.get("reset_type").and_then(|v| v.as_str()) == Some("codex_rate_limits")
        })
        .filter_map(|credit| {
            Some(CodexResetCredit {
                id: str_field(credit, "id")?,
                title: str_field(credit, "title").unwrap_or_else(|| "Full reset".into()),
                description: str_field(credit, "description"),
                expires_at: parse_when(credit.get("expires_at")),
            })
        })
        .collect::<Vec<_>>();
    Some(CodexResetCredits {
        available_count: credits.len() as u64,
        credits,
    })
}

/// ISO string (Claude) or unix seconds (Codex) → timestamp.
/// The Cursor SDK's credential store (`StoredSdkCredentials`, version 1):
/// the named user API key its browser login minted, plus identity/expiry.
fn parse_cursor_auth(auth: serde_json::Value) -> Option<Detected> {
    let api_key = str_field(&auth, "apiKey")?;
    let email = str_field(&auth, "email");
    let account_key = email.clone().unwrap_or_else(|| {
        let digest = Sha256::digest(api_key.as_bytes());
        format!("api-key:{}", &crate::repos::hex(&digest)[..12])
    });
    let expires_at = auth.get("apiKeyExpiresAtMs").and_then(|v| v.as_i64());
    // The key's expiry doubles as the plan chip — with 90-day keys it is the
    // one fact worth showing on the card.
    let plan = expires_at.and_then(|ms| {
        let when = DateTime::<Utc>::from_timestamp_millis(ms)?;
        Some(if ms < now_ms() {
            "Key expired".to_string()
        } else {
            format!("Key expires {}", when.format("%b %-d"))
        })
    });
    Some(Detected {
        account_key,
        profile: SlotProfile {
            email: email.unwrap_or_else(|| {
                let tail: String = api_key
                    .chars()
                    .skip(api_key.len().saturating_sub(4))
                    .collect();
                format!("API key ·…{tail}")
            }),
            display_name: None,
            organization: None,
            plan,
            auth_kind: AgentAuthKind::Oauth,
        },
        credentials: Some(auth),
        claude_config: None,
        store_key: None,
        identity_known: true,
    })
}

/// Present, parseable, and unexpired — what a run can actually use.
fn cursor_key_usable(auth: &serde_json::Value) -> bool {
    str_field(auth, "apiKey").is_some()
        && auth
            .get("apiKeyExpiresAtMs")
            .and_then(|v| v.as_i64())
            .is_none_or(|ms| ms > now_ms())
}

fn parse_when(value: Option<&serde_json::Value>) -> Option<DateTime<Utc>> {
    zeron_proto::plan_usage::parse_when(value)
}

fn usage_key(harness: HarnessId, account_key: &str) -> String {
    format!("{}:{account_key}", harness_slug(harness))
}

/// A short digest of a slot's credential blob — tells "same token that was
/// rejected" from "the CLI refreshed / the user re-logged in". Never the
/// secret itself: this lands in the usage cache file.
fn credentials_fingerprint(credentials: &serde_json::Value) -> String {
    crate::repos::hex(&Sha256::digest(credentials.to_string().as_bytes()))[..16].to_string()
}

/// Send one probe request and decode its JSON body, classifying every
/// failure. Logs provider/step/status/class/Retry-After — never the request
/// (bearer tokens) or the response body (it can echo account details).
async fn probe_json(
    provider: &'static str,
    step: &'static str,
    request: reqwest::RequestBuilder,
) -> Result<serde_json::Value, ProbeError> {
    let response = match request.send().await {
        Ok(response) => response,
        Err(err) => {
            let error = ProbeError::Network {
                timeout: err.is_timeout(),
            };
            tracing::warn!(
                provider,
                step,
                class = error.class(),
                connect = err.is_connect(),
                "agent usage probe failed"
            );
            return Err(error);
        }
    };
    let status = response.status();
    if !status.is_success() {
        let retry_after_secs = retry_after_secs(response.headers(), Utc::now());
        let error = classify_status(status.as_u16(), retry_after_secs);
        tracing::warn!(
            provider,
            step,
            status = status.as_u16(),
            class = error.class(),
            retry_after_s = ?retry_after_secs,
            "agent usage probe failed"
        );
        return Err(error);
    }
    response.json().await.map_err(|_| {
        tracing::warn!(
            provider,
            step,
            class = "schema",
            "agent usage probe: body is not JSON"
        );
        ProbeError::Schema
    })
}

fn classify_status(status: u16, retry_after_secs: Option<u64>) -> ProbeError {
    match status {
        401 | 403 => ProbeError::Unauthorized { status },
        429 => ProbeError::RateLimited { retry_after_secs },
        _ => ProbeError::Http {
            status,
            retry_after_secs,
        },
    }
}

/// `Retry-After` as delay-seconds or an HTTP-date (RFC 9110 §10.2.3).
fn retry_after_secs(headers: &reqwest::header::HeaderMap, now: DateTime<Utc>) -> Option<u64> {
    let value = headers
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim();
    if let Ok(secs) = value.parse::<u64>() {
        return Some(secs);
    }
    let at = DateTime::parse_from_rfc2822(value).ok()?;
    Some(
        at.with_timezone(&Utc)
            .signed_duration_since(now)
            .num_seconds()
            .max(0) as u64,
    )
}

/// A 2xx without the fields we parse: log the top-level KEYS (never values)
/// so schema drift is diagnosable from the log alone.
fn schema_error(provider: &'static str, body: &serde_json::Value) -> ProbeError {
    let keys: Vec<&str> = body
        .as_object()
        .map(|map| map.keys().map(String::as_str).collect())
        .unwrap_or_default();
    tracing::warn!(
        provider,
        class = "schema",
        ?keys,
        "agent usage probe: unexpected response shape"
    );
    ProbeError::Schema
}

/// The UI's reason line for an account whose last probe failed. `None` for
/// failures that need no explanation beyond the missing meters.
fn usage_error_message(
    harness: HarnessId,
    store_key: Option<&str>,
    active: bool,
    error: &ProbeError,
    entry: &UsageEntry,
    now: i64,
) -> Option<String> {
    let provider = match (harness, store_key) {
        (HarnessId::ClaudeCode, _) => "Anthropic",
        (HarnessId::Codex, _) => "OpenAI",
        (HarnessId::Cursor, _) => "Cursor",
        (HarnessId::Grok, _) => "xAI",
        (HarnessId::Devin, _) => "Devin",
        (_, Some(key)) => stores::upstream_vendor(key),
        _ => "the provider",
    };
    let retry = entry
        .retry_at
        .filter(|at| *at > now)
        .map(|at| format!(" — retrying in {}", short_duration(at - now)))
        .unwrap_or_default();
    Some(match error {
        ProbeError::RateLimited { .. } => format!("Rate limited by {provider}{retry}"),
        // Devin's key never expires on its own: a rejection means it was
        // revoked, whichever login it is.
        ProbeError::Unauthorized { .. } if harness == HarnessId::Devin => {
            "Signed out — sign in again".to_string()
        }
        ProbeError::Unauthorized { .. } if active => {
            // The CLI owns (and refreshes) the live token; it just hasn't yet.
            format!(
                "Session expired — it refreshes the next time {} runs",
                stores::cli_name(harness)
            )
        }
        // Codex-style slots aren't refreshed in the background (their
        // refresh tokens rotate); the CLI refreshes a switched-to login on
        // its next run. Hermes refreshes its own pool.
        ProbeError::Unauthorized { .. }
            if matches!(
                harness,
                HarnessId::Codex | HarnessId::Opencode | HarnessId::Pi
            ) =>
        {
            "Session expired — switch to it to refresh".to_string()
        }
        ProbeError::Unauthorized { .. } if harness == HarnessId::Hermes => {
            "Session expired — it refreshes the next time hermes uses it".to_string()
        }
        ProbeError::Unauthorized { .. } => "Signed out — sign in again".to_string(),
        ProbeError::Http { status, .. } if *status >= 500 => {
            format!("{provider} is having trouble ({status}){retry}")
        }
        ProbeError::Http { status, .. } => format!("Usage check failed ({status})"),
        ProbeError::Network { timeout: true } => format!("{provider} didn't respond{retry}"),
        ProbeError::Network { .. } => format!("Couldn't reach {provider}{retry}"),
        ProbeError::Schema => "Usage format changed — update Pill".to_string(),
        ProbeError::NoCredentials {
            why: NoCredentials::ApiKey,
        } => "API keys have no plan usage".to_string(),
        ProbeError::NoCredentials {
            why: NoCredentials::KeyExpired,
        } => "API key expired — connect again".to_string(),
        ProbeError::NoCredentials {
            why: NoCredentials::Missing,
        } => return None,
        ProbeError::NoCredentials {
            why: NoCredentials::Unsupported,
        } => "No usage view for this login".to_string(),
        ProbeError::UntrustedEndpoint => {
            "Usage skipped — this login names a server Pill doesn't recognize".to_string()
        }
    })
}

/// "45s" / "2m" / "3h" — the coarse countdown the reason line needs.
fn short_duration(ms: i64) -> String {
    let secs = (ms + 999) / 1000;
    if secs < 60 {
        format!("{secs}s")
    } else if secs < 3600 {
        format!("{}m", (secs + 59) / 60)
    } else {
        format!("{}h", (secs + 3599) / 3600)
    }
}

/// A usage reply from `harness`'s plan endpoint (Claude's `/api/oauth/usage`,
/// Codex's `/wham/usage`) as windows and the live plan label — for logins
/// whose usage is read elsewhere (Cloud's, by the vault).
pub(crate) fn usage_windows_from_reply(
    harness: HarnessId,
    body: &serde_json::Value,
) -> Option<(Vec<AgentUsageWindow>, Option<String>)> {
    let snapshot = match harness {
        HarnessId::ClaudeCode => claude_usage_windows(body),
        // Codex Security signs in with Codex's ChatGPT account: the same
        // `/wham/usage` windows.
        HarnessId::Codex | HarnessId::CodexSecurity => codex_usage_snapshot(body),
        _ => None,
    }?;
    Some((snapshot.windows, snapshot.plan_label))
}

/// Codex `/wham/usage`: primary/secondary windows + the live plan.
fn codex_usage_snapshot(body: &serde_json::Value) -> Option<UsageSnapshot> {
    zeron_proto::plan_usage::codex(body).map(|(windows, plan_label)| UsageSnapshot {
        windows,
        plan_label,
        codex_reset_credits: None,
    })
}

/// Windows from Claude's `/api/oauth/usage`: the 5-hour session and weekly
/// buckets, each a 0-100 `utilization` with an RFC3339 `resets_at`.
fn claude_usage_windows(body: &serde_json::Value) -> Option<UsageSnapshot> {
    zeron_proto::plan_usage::claude(body).map(|windows| UsageSnapshot {
        windows,
        plan_label: None,
        codex_reset_credits: None,
    })
}

/// The plan's two monthly buckets as Cursor itself reports them: first-party
/// models (Composer, Grok, ...; `autoPercentUsed`) and third-party API models
/// (`apiPercentUsed`). `totalSpend / limit` is wrong once bonus usage is
/// granted on top of the paid allowance (it counts the bonus against the limit:
/// 63989 / 7000 = 914% when Cursor shows 49%), so these are read as given.
fn cursor_bucket_windows(body: &serde_json::Value) -> Vec<AgentUsageWindow> {
    let Some(plan) = body.get("planUsage") else {
        return Vec::new();
    };
    let resets_at = json_ms(body.get("billingCycleEnd"));
    [
        (zeron_proto::CURSOR_USAGE_CURSOR, "autoPercentUsed"),
        (zeron_proto::CURSOR_USAGE_OTHER, "apiPercentUsed"),
    ]
    .into_iter()
    .filter_map(|(label, field)| {
        let percent = plan.get(field).and_then(|v| v.as_f64())?;
        Some(AgentUsageWindow {
            label: label.to_string(),
            used_fraction: (percent / 100.0).clamp(0.0, 1.0) as f32,
            resets_at,
        })
    })
    .collect()
}

/// `GetSandUsageStatus`: the Grok Bot plan's weekly quota. `usagePercent` is
/// read on the same 0-100 scale as the plan buckets (observed 0.177784 an hour
/// into a fresh period), not as a 0-1 fraction.
fn cursor_grok_window(body: &serde_json::Value) -> Option<AgentUsageWindow> {
    let percent = body.get("usagePercent").and_then(|v| v.as_f64())?;
    Some(AgentUsageWindow {
        label: zeron_proto::CURSOR_USAGE_GROK.to_string(),
        used_fraction: (percent / 100.0).clamp(0.0, 1.0) as f32,
        resets_at: body
            .get("nextResetTimestampUtc")
            .and_then(|v| v.as_str())
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|t| t.with_timezone(&Utc)),
    })
}

/// The billing-cycle window from Cursor's `GetCurrentPeriodUsage`. The blended
/// percent is derived from spend/limit in cents: the payload's own
/// `totalPercentUsed` disagrees with the number Cursor's UI narrates ("You've
/// used 72% of your included usage" against `totalSpend`/`limit`, not the
/// precomputed 11.5). proto3 JSON omits zero-valued fields, so an absent
/// `limit` means unusable, not 0% — a synthetic 0% would render a healthy bar
/// for an account whose usage nobody knows.
fn cursor_usage_window(body: &serde_json::Value) -> Option<AgentUsageWindow> {
    let plan = body.get("planUsage")?;
    let limit = plan.get("limit").and_then(|v| v.as_f64())?;
    if limit <= 0.0 {
        return None;
    }
    let used = plan
        .get("totalSpend")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    Some(AgentUsageWindow {
        label: "Month".to_string(),
        used_fraction: (used / limit) as f32,
        resets_at: json_ms(body.get("billingCycleEnd")),
    })
}

/// Unix-millis timestamp arriving as a JSON number or proto3 int64 string.
fn json_ms(value: Option<&serde_json::Value>) -> Option<DateTime<Utc>> {
    let ms = match value? {
        serde_json::Value::Number(n) => n.as_i64()?,
        serde_json::Value::String(s) => s.parse::<i64>().ok()?,
        _ => return None,
    };
    DateTime::<Utc>::from_timestamp_millis(ms)
}

fn scan_openai_url(output: &str) -> Option<String> {
    scan_https_url(output, &["auth.openai.com"])
}

/// Terminal escape sequences (colours, cursor moves) removed — the CLIs
/// colour their sign-in urls and codes.
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.peek() {
            // CSI: parameters/intermediates up to a final byte in @..~.
            Some('[') => {
                chars.next();
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            // OSC (hyperlinks): up to BEL or ESC \.
            Some(']') => {
                chars.next();
                while let Some(c) = chars.next() {
                    if c == '\u{7}' {
                        break;
                    }
                    if c == '\u{1b}' {
                        chars.next();
                        break;
                    }
                }
            }
            _ => {
                chars.next();
            }
        }
    }
    out
}

/// The first `https://` url in `output` (escapes stripped) whose host is
/// one of `hosts` or a subdomain of one (on a label boundary), with no
/// userinfo or explicit port — see [`stores::trusted_page`].
fn scan_https_url(output: &str, hosts: &[&str]) -> Option<String> {
    let text = strip_ansi(output);
    let mut rest = text.as_str();
    while let Some(start) = rest.find("https://") {
        let candidate = &rest[start..];
        let end = candidate
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>'))
            .unwrap_or(candidate.len());
        let url = candidate[..end].trim_end_matches(['.', ',', ';', ')', ']']);
        if stores::trusted_page(url, hosts) {
            return Some(url.to_string());
        }
        rest = &candidate[end.max(1)..];
    }
    None
}

/// A device-flow user code a CLI printed for the user to type in: `Code:
/// ABCD-1234` / `enter code: ABCD-1234` on one line, or a line saying to
/// enter the code followed by the code alone. `None` for anything else — a
/// loopback login's output has no code.
fn scan_device_code(output: &str) -> Option<String> {
    let text = strip_ansi(output);
    let is_code = |token: &str| {
        let token = token.trim();
        (4..=16).contains(&token.len())
            && token.chars().any(|c| c.is_ascii_digit() || c == '-')
            && token
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '-')
            && !token.starts_with('-')
    };
    let lines: Vec<&str> = text.lines().collect();
    for (ix, line) in lines.iter().enumerate() {
        let lower = line.to_ascii_lowercase();
        let Some(at) = lower.rfind("code") else {
            continue;
        };
        let after = line[at + 4..].trim_start_matches([':', ' ', '\t']);
        if let Some(token) = after.split_whitespace().next()
            && is_code(token)
        {
            return Some(token.to_string());
        }
        if (lower.contains("enter") || lower.trim_end().ends_with("code:"))
            && let Some(next) = lines[ix + 1..].iter().find(|l| !l.trim().is_empty())
            && is_code(next)
        {
            return Some(next.trim().to_string());
        }
    }
    None
}

/// Path of the no-op "browser" script `start_codex_login` hands the CLI via
/// `BROWSER` so `codex login` doesn't open a second authorization tab (the
/// app opens the one tab). Unix only — `webbrowser` only consults `BROWSER`
/// on unix; elsewhere the CLI's own open is left as-is.
#[cfg(unix)]
fn ensure_noop_browser(root: &Path) -> Option<PathBuf> {
    const SCRIPT: &str = "#!/bin/sh\nexit 0\n";
    let path = root.join(".noop-browser");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(SCRIPT) {
        std::fs::write(&path, SCRIPT).ok()?;
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).ok()?;
    }
    Some(path)
}

/// A "browser" that records the url it was asked to open into
/// `$ZERON_LOGIN_URL_FILE` instead of opening it — so the app opens the
/// one tab (on the requesting device, for a remote login) even when the CLI
/// never prints its sign-in url. Unix only, like [`ensure_noop_browser`].
#[cfg(unix)]
fn ensure_recording_browser(root: &Path) -> Option<PathBuf> {
    // `umask 077`: should the file not exist yet, it's still owner-only
    // (the sign-in pre-creates it 0600).
    const SCRIPT: &str = "#!/bin/sh\numask 077\n[ -n \"$ZERON_LOGIN_URL_FILE\" ] && \
                          printf '%s\\n' \"$1\" >> \"$ZERON_LOGIN_URL_FILE\"\nexit 0\n";
    let path = root.join(".record-browser");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(SCRIPT) {
        std::fs::write(&path, SCRIPT).ok()?;
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).ok()?;
    }
    Some(path)
}

/// First JSONL frame with the given `ev` in a cursor-shim output accumulator.
fn scan_shim_event(output: &str, ev: &str) -> Option<serde_json::Value> {
    output.lines().find_map(|line| {
        let v: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
        (v.get("ev").and_then(|e| e.as_str()) == Some(ev)).then_some(v)
    })
}

/// The Cursor SDK's sign-in page from the shim's `auth-url` frame — only a
/// Cursor https page (it's opened on the requesting device).
fn scan_cursor_url(output: &str) -> Option<String> {
    str_field(&scan_shim_event(output, "auth-url")?, "url")
        .filter(|url| stores::trusted_page(url, CURSOR_DOMAINS))
}

/// Where the Cursor SDK's browser sign-in lives.
const CURSOR_DOMAINS: &[&str] = &["cursor.com", "cursor.sh"];

fn scan_shim_fatal(output: &str) -> Option<String> {
    str_field(&scan_shim_event(output, "fatal")?, "message")
}

type LoginChildHandles = (
    Arc<Mutex<Option<zeron_harness::process::Child>>>,
    Arc<Mutex<String>>,
    Arc<Mutex<Option<Option<i32>>>>,
);

/// Wire a spawned login child: both pipes accumulate into one output buffer
/// (the URL can land on either stream), and a monitor polls `try_wait` so the
/// child is reaped without owning it — the cancel path needs concurrent kill
/// access.
fn wire_login_child(mut child: zeron_harness::process::Child) -> LoginChildHandles {
    let output = Arc::new(Mutex::new(String::new()));
    for pipe in [
        child
            .stdout
            .take()
            .map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Send + Unpin>),
        child
            .stderr
            .take()
            .map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Send + Unpin>),
    ]
    .into_iter()
    .flatten()
    {
        let sink = output.clone();
        tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            let mut pipe = pipe;
            let mut buf = [0u8; 4096];
            while let Ok(n) = pipe.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                lock(&sink).push_str(&String::from_utf8_lossy(&buf[..n]));
            }
        });
    }
    let child = Arc::new(Mutex::new(Some(child)));
    let exit: Arc<Mutex<Option<Option<i32>>>> = Arc::new(Mutex::new(None));
    {
        let child = child.clone();
        let exit = exit.clone();
        tokio::spawn(async move {
            loop {
                {
                    let mut slot = lock(&child);
                    match slot.as_mut().map(|c| c.try_wait()) {
                        None => break,
                        Some(Ok(Some(status))) => {
                            *lock(&exit) = Some(status.code());
                            *slot = None;
                            break;
                        }
                        Some(Ok(None)) => {}
                        Some(Err(_)) => {
                            *lock(&exit) = Some(None);
                            *slot = None;
                            break;
                        }
                    }
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        });
    }
    (child, output, exit)
}

/// The user-facing reason a login child exited without credentials: its last
/// output line, redacted (a CLI's last words can carry a url or a code).
fn login_child_failure(code: Option<i32>, output: &Mutex<String>) -> String {
    if code == Some(0) {
        return "The sign-in finished without credentials.".into();
    }
    let output = lock(output);
    let last = strip_ansi(&output)
        .trim()
        .lines()
        .last()
        .unwrap_or("sign-in failed")
        .to_string();
    zeron_harness::redact::redact_output(&last)
}

/// Wait for a captured `codex login` to write a ChatGPT token set into its
/// throwaway home. An API-key login can't be refreshed by the vault, so it
/// is refused rather than uploaded.
async fn await_codex_capture(
    auth_file: &Path,
    output: &Mutex<String>,
    exit: &Mutex<Option<Option<i32>>>,
    state: &Mutex<TaskLoginState>,
) -> Result<serde_json::Value, String> {
    let complete = |auth: &serde_json::Value| {
        let tokens = auth.get("tokens")?;
        ["id_token", "access_token", "refresh_token"]
            .iter()
            .all(|k| {
                tokens
                    .get(k)
                    .and_then(|v| v.as_str())
                    .is_some_and(|v| !v.is_empty())
            })
            .then_some(())
    };
    loop {
        // Read before checking exit: the CLI may write and exit in one tick.
        let exited = *lock(exit);
        if let Some(auth) = read_json(auth_file) {
            if complete(&auth).is_some() {
                return Ok(auth);
            }
            if auth.get("OPENAI_API_KEY").is_some() && auth.get("tokens").is_none() {
                return Err(
                    "Codex signed in with an API key, which Cloud can't refresh — sign \
                            in with ChatGPT, or save the key as an OpenAI API key instead."
                        .into(),
                );
            }
        }
        if let Some(code) = exited {
            return Err(login_child_failure(code, output));
        }
        {
            let mut state = lock(state);
            if state.url.is_none() {
                state.url = scan_openai_url(&lock(output));
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

/// Kills a captured sign-in's CLI when its task ends or is aborted (cancel,
/// a superseding sign-in, engine shutdown).
struct KillOnDrop(Arc<Mutex<Option<zeron_harness::process::Child>>>);

impl Drop for KillOnDrop {
    fn drop(&mut self) {
        if let Some(child) = lock(&self.0).as_mut() {
            let _ = child.start_kill();
        }
    }
}

/// Securely deletes a captured sign-in's throwaway home when dropped: every
/// regular file is overwritten with zeros and synced before the tree is
/// removed. Best effort by nature — copy-on-write filesystems and SSD wear
/// levelling may keep old blocks — but nothing readable stays behind under
/// the path, and a crash leaves only `.login-*` dirs the startup sweep
/// reclaims.
struct ShredOnDrop(PathBuf);

impl Drop for ShredOnDrop {
    fn drop(&mut self) {
        shred_dir(&self.0);
    }
}

fn shred_dir(dir: &Path) {
    fn overwrite(dir: &Path) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                overwrite(&entry.path());
            } else if kind.is_file()
                && let Ok(mut file) = std::fs::OpenOptions::new().write(true).open(entry.path())
                && let Ok(meta) = file.metadata()
            {
                use std::io::Write;
                let zeros = [0u8; 4096];
                let mut left = meta.len();
                while left > 0 {
                    let n = left.min(zeros.len() as u64) as usize;
                    if file.write_all(&zeros[..n]).is_err() {
                        break;
                    }
                    left -= n as u64;
                }
                let _ = file.sync_all();
            }
        }
    }
    overwrite(dir);
    if let Err(error) = std::fs::remove_dir_all(dir)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!(dir = %dir.display(), %error, "could not remove a sign-in home");
    }
}

/// Wait briefly for the login child to print its authorize URL (empty when it
/// exits or stays silent past the deadline — the flow still completes via
/// poll; the UI just can't offer an open-browser button).
async fn await_login_url(
    output: &Arc<Mutex<String>>,
    exit: &Arc<Mutex<Option<Option<i32>>>>,
    scan: fn(&str) -> Option<String>,
) -> String {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(url) = scan(&lock(output)) {
            break url;
        }
        if lock(exit).is_some() || Instant::now() > deadline {
            break String::new();
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// 32 random bytes (two v4 uuids — OS randomness), base64url without
/// padding (43 chars): the size Claude Code uses for both its PKCE verifier
/// and its OAuth `state`.
fn random_url_token() -> String {
    let raw: Vec<u8> = uuid::Uuid::new_v4()
        .as_bytes()
        .iter()
        .chain(uuid::Uuid::new_v4().as_bytes())
        .copied()
        .collect();
    BASE64_URL.encode(&raw)
}

/// PKCE: a verifier of 32 random bytes and its S256 challenge.
fn pkce_pair() -> (String, String) {
    let verifier = random_url_token();
    let challenge = BASE64_URL.encode(Sha256::digest(verifier.as_bytes()));
    (verifier, challenge)
}

/// The loopback port an authorize url's `redirect_uri` lands on — where the
/// login's CLI (or our own listener) waits for the browser. `None` for flows
/// that don't redirect to this machine.
/// Whether a remote login's reported callback `port` may be forwarded on this
/// device: never a privileged port, and only the one its authorize `url`
/// actually redirects to — a buggy or hostile peer can't make us bind (and
/// receive local traffic on) an arbitrary loopback port.
pub(crate) fn tunnel_port_allowed(port: u16, url: Option<&str>) -> bool {
    port >= 1024
        && url
            .and_then(loopback_port)
            .is_some_and(|redirect| redirect == port)
}

pub(crate) fn loopback_port(url: &str) -> Option<u16> {
    let url = reqwest::Url::parse(url).ok()?;
    let redirect = url
        .query_pairs()
        .find(|(key, _)| key == "redirect_uri")
        .map(|(_, value)| value.into_owned())?;
    let redirect = reqwest::Url::parse(&redirect).ok()?;
    let loopback = matches!(
        redirect.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]")
    );
    (redirect.scheme() == "http" && loopback)
        .then(|| redirect.port())
        .flatten()
}

/// Serve Claude's loopback redirect until a `/callback` request carries our
/// `state`: its `code`, or why the provider refused. Strays — a favicon, a
/// request with anyone else's state — are answered and ignored, so a stray
/// can neither finish nor kill the login. Returns the browser's socket, to
/// be answered once the code is redeemed.
async fn await_claude_callback(
    listener: &tokio::net::TcpListener,
    state: &str,
) -> (Result<String, String>, tokio::net::TcpStream) {
    await_loopback_callback(listener, "/callback", state, "Claude").await
}

/// [`await_claude_callback`] for any loopback redirect: serve `path` until a
/// request carries our `state`; `who` names the provider in a refusal.
async fn await_loopback_callback(
    listener: &tokio::net::TcpListener,
    path: &str,
    state: &str,
    who: &str,
) -> (Result<String, String>, tokio::net::TcpStream) {
    use tokio::io::AsyncWriteExt as _;
    loop {
        let Ok((mut socket, _)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let Some(target) = read_request_target(&mut socket).await else {
            continue;
        };
        let url = reqwest::Url::parse(&format!("http://localhost{target}")).ok();
        let Some(url) = url.filter(|url| url.path() == path) else {
            let _ = socket
                .write_all(http_response("404 Not Found", &[], "").as_bytes())
                .await;
            continue;
        };
        let param = |name: &str| {
            url.query_pairs()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.into_owned())
        };
        if param("state").as_deref() != Some(state) {
            let _ = socket
                .write_all(http_response("400 Bad Request", &[], "Unknown sign-in.").as_bytes())
                .await;
            continue;
        }
        if let Some(code) = param("code").filter(|code| !code.is_empty()) {
            return (Ok(code), socket);
        }
        let reason = param("error_description")
            .or_else(|| param("error"))
            .unwrap_or_else(|| "no authorization code came back".into());
        return (Err(format!("{who} sign-in failed: {reason}")), socket);
    }
}

/// The request target of a browser's `GET` (headers read and discarded).
async fn read_request_target(socket: &mut tokio::net::TcpStream) -> Option<String> {
    use tokio::io::AsyncReadExt as _;
    let mut head = Vec::new();
    let mut chunk = [0u8; 2048];
    let read = async {
        while !head.windows(4).any(|w| w == b"\r\n\r\n") && head.len() < 16 * 1024 {
            let n = socket.read(&mut chunk).await.ok()?;
            if n == 0 {
                break;
            }
            head.extend_from_slice(&chunk[..n]);
        }
        Some(())
    };
    tokio::time::timeout(Duration::from_secs(10), read)
        .await
        .ok()??;
    let line = String::from_utf8_lossy(&head);
    let mut parts = line.lines().next()?.split_whitespace();
    (parts.next()? == "GET").then_some(())?;
    parts
        .next()
        .filter(|target| target.starts_with('/'))
        .map(str::to_string)
}

fn http_response(status: &str, headers: &[(&str, &str)], body: &str) -> String {
    let mut response = format!("HTTP/1.1 {status}\r\n");
    for (name, value) in headers {
        response.push_str(&format!("{name}: {value}\r\n"));
    }
    response.push_str(&format!(
        "Content-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{body}",
        body.len()
    ));
    response
}

fn html_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Minimal percent-encoding for OAuth query params (matches `encodeURIComponent`
/// for the constant inputs used here).
fn urlencode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3);
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'_'
            | b'.'
            | b'!'
            | b'~'
            | b'*'
            | b'\''
            | b'('
            | b')' => out.push(byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// Atomic + owner-only from birth — live tokens.
fn write_claude_creds_file(
    store: &ClaudeStore,
    credentials: &serde_json::Value,
) -> Result<(), EngineError> {
    std::fs::create_dir_all(&store.sign_in_dir)?;
    write_file_atomic(
        &store.creds_file(),
        credentials.to_string().as_bytes(),
        true,
    )
}

fn remove_if_exists(file: &Path) -> Result<(), EngineError> {
    match std::fs::remove_file(file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// Atomic write via a same-dir temp file + rename; `secret` = 0600 from birth.
///
/// The temp file has a random name and is created exclusively (`O_CREAT |
/// O_EXCL`, which never follows or reuses a pre-planted path or symlink),
/// gets its permissions set on the open handle before any byte is written,
/// is fsynced, then renamed over `file` — replacing a symlink there rather
/// than writing through it. A crash leaves at worst an owner-only temp file
/// and never a torn target.
fn write_file_atomic(file: &Path, bytes: &[u8], secret: bool) -> Result<(), EngineError> {
    stage_file_atomic(file, bytes, secret)?
        .persist(file)
        .map_err(|e| EngineError::from(e.error))?;
    Ok(())
}

/// The first half of [`write_file_atomic`]: `bytes` written and synced to a
/// fresh, exclusive, same-directory temp file with the final permissions,
/// ready to `persist` over `file`. Callers that must re-check the target
/// right before replacing it (see `stores::merge_json_entry`) stage first, so
/// only the comparison and the rename remain between their check and the
/// swap. Dropping the returned file deletes it.
fn stage_file_atomic(
    file: &Path,
    bytes: &[u8],
    secret: bool,
) -> Result<tempfile::NamedTempFile, EngineError> {
    use std::io::Write;
    let dir = file
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let name = file
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut tmp = tempfile::Builder::new()
        .prefix(&format!(".{name}."))
        .suffix(".tmp")
        .tempfile_in(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // Secrets: owner-only. Anything else keeps the target's mode (a
        // config file the user made group-readable stays so).
        let mode = if secret {
            0o600
        } else {
            std::fs::metadata(file)
                .map(|m| m.permissions().mode() & 0o777)
                .unwrap_or(0o644)
        };
        tmp.as_file()
            .set_permissions(std::fs::Permissions::from_mode(mode))?;
    }
    #[cfg(not(unix))]
    let _ = secret;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    Ok(tmp)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Keychain the engine can't use (the search and the write both
    /// refused, as reported from an engine outside the login session) must
    /// not leave Claude Code signed out: the login lands in its credentials
    /// file, Claude Code's own fallback. An item it can't update would shadow
    /// that file, so then it errs with the way out.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn claude_login_falls_back_to_the_file_when_the_keychain_refuses() {
        use std::os::unix::fs::PermissionsExt;
        let _alone = keychain::SECURITY_TEST.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let security = dir.path().join("security");
        let item = dir.path().join("item-exists");
        std::fs::write(
            &security,
            format!(
                "#!/bin/sh\n\
                 case \"$1\" in\n\
                 find-generic-password) [ -f '{}' ] && exit 0; exit 44 ;;\n\
                 add-generic-password) echo 'security: SecKeychainSearchCreateFromAttributes: One or more parameters passed to a function were not valid.' >&2;\n\
                   echo 'security: SecKeychainItemCreateFromContent (<default>): Unable to obtain authorization for this operation.' >&2; exit 1 ;;\n\
                 esac\nexit 1\n",
                item.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&security, std::fs::Permissions::from_mode(0o755)).unwrap();
        *keychain::SECURITY_OVERRIDE.lock().unwrap() = Some(security);

        let mut config = AgentAccountsConfig::isolated(&dir.path().join("root"));
        config.claude_keychain_service = Some("Claude Code-credentials-test".into());
        let accounts = AgentAccounts::new(config.clone());
        let claude = accounts.lock_claude().await.unwrap();
        let creds =
            serde_json::json!({ "claudeAiOauth": { "accessToken": "a", "refreshToken": "r" } });

        accounts
            .write_claude_credentials(&claude, &creds)
            .await
            .expect("falls back to the file");
        let written: serde_json::Value =
            serde_json::from_slice(&std::fs::read(config.claude_creds_file()).unwrap()).unwrap();
        assert_eq!(written, creds);
        assert_eq!(
            std::fs::metadata(config.claude_creds_file())
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        // Read back the same way Claude Code would: Keychain empty → the file.
        assert_eq!(
            accounts.read_claude_credentials(&claude.store).await.0,
            Some(creds.clone())
        );

        std::fs::remove_file(config.claude_creds_file()).unwrap();
        std::fs::write(&item, "").unwrap();
        let err = accounts
            .write_claude_credentials(&claude, &creds)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("/login"), "{err}");
        assert!(
            !config.claude_creds_file().exists(),
            "no file the Keychain item would shadow"
        );

        *keychain::SECURITY_OVERRIDE.lock().unwrap() = None;
    }

    /// A login replaced in the Keychain is put back there when the identity
    /// file can't be replaced: the item as it was, none where there was none,
    /// and one it wouldn't show signed out, never left with the new tokens.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_keychain_login_is_put_back_when_the_identity_is_not_replaced() {
        use std::os::unix::fs::PermissionsExt;
        let _alone = keychain::SECURITY_TEST.lock().await;
        let old = serde_json::json!({ "claudeAiOauth": { "refreshToken": "old" }, "mcpOAuth": 1 });
        let new = serde_json::json!({ "claudeAiOauth": { "refreshToken": "new" }, "mcpOAuth": 1 });
        let out = serde_json::json!({ "mcpOAuth": 1 });
        for (held, shown, left) in [
            (Some(&old), true, Some(&old)),
            (None, true, None),
            (Some(&old), false, Some(&out)),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let [security, item, denied] =
                ["security", "item", "denied"].map(|name| dir.path().join(name));
            // Told `<verb> ... -w <secret>` to add, `... -w` last to read.
            std::fs::write(
                &security,
                format!(
                    "#!/bin/sh\nverb=$1; for last; do :; done\n\
                     case \"$verb\" in\n\
                     add-generic-password) printf %s \"$last\" > '{item}'; exit ;;\n\
                     delete-generic-password) rm '{item}' || exit 44; exit ;;\n\
                     find-generic-password) [ -f '{item}' ] || exit 44\n\
                       [ \"$last\" = -w ] || exit 0\n\
                       [ ! -f '{denied}' ] && cat '{item}'; exit ;;\n\
                     esac\nexit 1\n",
                    item = item.display(),
                    denied = denied.display(),
                ),
            )
            .unwrap();
            std::fs::set_permissions(&security, std::fs::Permissions::from_mode(0o755)).unwrap();
            if let Some(held) = held {
                std::fs::write(&item, held.to_string()).unwrap();
            }
            if !shown {
                std::fs::write(&denied, "").unwrap();
            }
            *keychain::SECURITY_OVERRIDE.lock().unwrap() = Some(security);
            let mut config = AgentAccountsConfig::isolated(&dir.path().join("root"));
            config.claude_keychain_service = Some("Claude Code-credentials-test".into());
            let file = config.claude_config_file.clone();
            let accounts = AgentAccounts::new(config.clone());
            let claude = accounts.lock_claude().await.unwrap();
            let was = accounts.read_claude_credentials(&claude.store).await;
            assert_eq!(was.0.as_ref(), held.filter(|_| shown));
            assert_eq!(was.1.is_some(), !shown);

            let refused = accounts
                .replace_claude_login(&claude, &was, ClaudeChange::SignIn(&new), |map| {
                    map.insert("oauthAccount".into(), "new".into());
                    let _ = std::fs::create_dir_all(&file);
                })
                .await;
            assert!(refused.is_err());
            assert_eq!(read_json(&item).as_ref(), left);
            assert!(!config.claude_creds_file().exists());
        }
        *keychain::SECURITY_OVERRIDE.lock().unwrap() = None;
    }

    /// A stand-in for `security`, whose one item is in `item`, by what is in
    /// its dir besides: `silent` (its lookup fails, or never ends where that
    /// says `hang`), `denied` (the secret isn't shown), `readonly` (nothing is
    /// added or deleted, for what that says), `mutes` (it is `silent` once
    /// something is added), `late` (what is added is said not to be), `asks`
    /// (the verb it names waits until it is gone, as for a dialog's answer),
    /// `then-asks` (what `asks` is once something is added), `other` (another
    /// user name has an item too, which only a lookup that names none finds),
    /// `lingers` (something keeps its stderr open after a change). It shows a
    /// secret that isn't printable ASCII in hex. Every verb it is given is in
    /// `verbs`.
    #[cfg(target_os = "macos")]
    struct FakeKeychain {
        dir: tempfile::TempDir,
        accounts: AgentAccounts,
        config: AgentAccountsConfig,
        _alone: tokio::sync::MutexGuard<'static, ()>,
    }

    #[cfg(target_os = "macos")]
    impl FakeKeychain {
        async fn new() -> Self {
            use std::os::unix::fs::PermissionsExt;
            let alone = keychain::SECURITY_TEST.lock().await;
            let dir = tempfile::tempdir().unwrap();
            let security = dir.path().join("security");
            std::fs::write(
                &security,
                format!(
                    "#!/bin/sh\ncd '{}' || exit 1\necho \"$1\" >> verbs\n\
                     verb=$1; for last; do :; done\n\
                     case \"$verb\" in\n\
                     find-generic-password)\n\
                       if [ -f silent ]; then grep -q hang silent && exec sleep 5; exit 1; fi\n\
                       [ \"$last\" = -w ] || [ ! -f other ] || exit 0\n\
                       [ -f item ] || exit 44\n\
                       [ \"$last\" = -w ] || exit 0\n\
                       [ ! -f denied ] || exit 1\n\
                       if LC_ALL=C grep -q '[^ -~]' item; then od -An -v -tx1 item | tr -d ' \\n'; else cat item; fi; exit ;;\n\
                     esac\n\
                     if [ -f lingers ]; then sleep 20 & fi\n\
                     while grep -qs \"$verb\" asks; do sleep 0.05; done\n\
                     [ ! -f readonly ] || {{ cat readonly >&2; exit 1; }}\n\
                     case \"$verb\" in\n\
                     add-generic-password) printf %s \"$last\" > item; [ ! -f mutes ] || : > silent; [ ! -f then-asks ] || mv then-asks asks; [ ! -f late ]; exit ;;\n\
                     delete-generic-password) rm item || exit 44; exit ;;\n\
                     esac\nexit 1\n",
                    dir.path().display()
                ),
            )
            .unwrap();
            std::fs::set_permissions(&security, std::fs::Permissions::from_mode(0o755)).unwrap();
            *keychain::SECURITY_OVERRIDE.lock().unwrap() = Some(security);
            let mut config = AgentAccountsConfig::isolated(&dir.path().join("root"));
            config.claude_keychain_service = Some("Claude Code-credentials-test".into());
            std::fs::create_dir_all(&config.claude_config_dir).unwrap();
            Self {
                accounts: AgentAccounts::new(config.clone()),
                dir,
                config,
                _alone: alone,
            }
        }

        fn at(&self, name: &str) -> PathBuf {
            self.dir.path().join(name)
        }

        fn set(&self, name: &str, value: impl std::fmt::Display) {
            std::fs::write(self.at(name), value.to_string()).unwrap();
        }

        fn unset(&self, name: &str) {
            std::fs::remove_file(self.at(name)).unwrap();
        }

        /// Has a change that `asks` be given up on after a second.
        fn hurry(&self) {
            *keychain::CHANGE_TIMEOUT_OVERRIDE.lock().unwrap() = Some(Duration::from_secs(1));
        }

        /// Answer what `asks`, and give whatever still waits for it the time
        /// to be done.
        async fn answer_late(&self) {
            self.unset("asks");
            tokio::time::sleep(Duration::from_millis(500)).await;
        }

        /// Have `acct-a` live by the identity file, and `acct-b` saved.
        fn live_beside_saved(&self) -> (serde_json::Value, Slot) {
            let identity = serde_json::json!({
                "oauthAccount": { "accountUuid": "acct-a", "emailAddress": "a@example.com" }
            });
            std::fs::write(&self.config.claude_config_file, identity.to_string()).unwrap();
            let expires = now_ms() + 3_600_000;
            let slot = login_tests::claude_slot("acct-b", "b@example.com", "rt-b", expires);
            self.accounts.write_slot(&slot).unwrap();
            (identity, slot)
        }

        /// Have the Keychain hold nothing that can be read: an entry that was
        /// cut off, or another user name's alone.
        fn set_unusable(&self, state: &str) {
            match state {
                "cut off" => self.set("item", r#"{"claudeAiOauth":{"refreshToken":"li"#),
                "other" => self.set("other", ""),
                _ => unreachable!("{state}"),
            }
        }

        /// What the item and the credentials file hold.
        fn held(&self) -> [Option<serde_json::Value>; 2] {
            [self.at("item"), self.config.claude_creds_file()].map(|file| read_json(&file))
        }

        fn write_file(&self, login: &serde_json::Value) {
            std::fs::write(self.config.claude_creds_file(), login.to_string()).unwrap();
        }

        /// Replace the login by `new` where its identity file can't be, which
        /// is then as it was: what is said of it.
        async fn replace_in_vain(&self, was: &ClaudeRead, new: &serde_json::Value) -> String {
            self.change_in_vain(was, ClaudeChange::SignIn(new)).await
        }

        /// [`Self::replace_in_vain`], for a sign-out as well.
        async fn change_in_vain(&self, was: &ClaudeRead, change: ClaudeChange<'_>) -> String {
            let claude = self.accounts.lock_claude().await.unwrap();
            let file = &self.config.claude_config_file;
            let identity = std::fs::read(file).ok();
            let refused = self
                .accounts
                .replace_claude_login(&claude, was, change, |map| {
                    map.insert("oauthAccount".into(), "new".into());
                    let _ = std::fs::remove_file(file);
                    let _ = std::fs::create_dir_all(file);
                })
                .await;
            std::fs::remove_dir(file).unwrap();
            if let Some(identity) = identity {
                std::fs::write(file, identity).unwrap();
            }
            refused.unwrap_err().to_string()
        }

        /// Whether anything in the Keychain was changed, or tried to be.
        fn was_changed(&self) -> bool {
            let verbs = std::fs::read_to_string(self.at("verbs")).unwrap();
            verbs.lines().any(|verb| verb != "find-generic-password")
        }
    }

    #[cfg(target_os = "macos")]
    impl Drop for FakeKeychain {
        fn drop(&mut self) {
            *keychain::SECURITY_OVERRIDE.lock().unwrap() = None;
            *keychain::CHANGE_TIMEOUT_OVERRIDE.lock().unwrap() = None;
        }
    }

    #[cfg(target_os = "macos")]
    fn keychain_login(token: &str) -> serde_json::Value {
        serde_json::json!({ "claudeAiOauth": { "refreshToken": token }, "mcpOAuth": 1 })
    }

    /// A Keychain that doesn't say whether it holds a login, by an error or by
    /// no answer at all, may hold one that goes before the file: nothing is
    /// written in either, with a file there and without.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_keychain_that_does_not_answer_is_not_written_around() {
        let fake = FakeKeychain::new().await;
        let (old, new) = (keychain_login("old"), keychain_login("new"));
        let claude = fake.accounts.lock_claude().await.unwrap();
        fake.set("item", &old);
        for silent in ["refused", "hang"] {
            fake.set("silent", silent);
            if silent == "hang" {
                // Its time to answer in is then over at once.
                tokio::time::pause();
            }
            for file in [None, Some(&old)] {
                if let Some(file) = file {
                    fake.write_file(file);
                }
                let refused = fake.accounts.write_claude_credentials(&claude, &new).await;
                let err = refused.unwrap_err().to_string();
                assert!(err.contains("Keychain didn't answer"), "{silent}: {err}");
                assert_eq!(fake.held(), [Some(&old), file].map(Option::<&_>::cloned));
            }
            std::fs::remove_file(fake.config.claude_creds_file()).unwrap();
        }
        let verbs = std::fs::read_to_string(fake.at("verbs")).unwrap();
        assert!(
            verbs.lines().all(|verb| verb == "find-generic-password"),
            "{verbs}"
        );
    }

    /// A login written in the file is put back there, or taken away again,
    /// though the Keychain didn't answer when the one before was read.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_file_login_is_put_back_though_the_keychain_had_not_answered() {
        for before in [Some(keychain_login("old")), None] {
            let fake = FakeKeychain::new().await;
            if let Some(before) = &before {
                fake.write_file(before);
            }
            fake.set("silent", "refused");
            let store = fake.config.claude_store();
            let was = fake.accounts.read_claude_credentials(&store).await;
            assert_eq!((&was.0, was.1.is_some()), (&before, true));
            fake.unset("silent");
            // So that with no file there it is not the Keychain's either.
            fake.set("readonly", "refused");
            fake.replace_in_vain(&was, &keychain_login("new")).await;
            assert_eq!(fake.held(), [None, before]);
        }
    }

    /// A Keychain that made the item though it said it had not is left without
    /// it, as is the file that was written in its place.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_login_the_keychain_took_after_all_is_taken_away_too() {
        let fake = FakeKeychain::new().await;
        fake.set("late", "");
        let store = fake.config.claude_store();
        let was = fake.accounts.read_claude_credentials(&store).await;
        assert_eq!(was, (None, None));
        let new = keychain_login("new");
        let claude = fake.accounts.lock_claude().await.unwrap();
        let written = fake.accounts.write_claude_credentials(&claude, &new).await;
        assert!(matches!(written, Ok(ClaudeCredsTarget::File)));
        assert_eq!(fake.held(), [Some(new.clone()), Some(new.clone())]);
        drop(claude);
        fake.unset("item");
        std::fs::remove_file(fake.config.claude_creds_file()).unwrap();
        fake.replace_in_vain(&was, &new).await;
        assert_eq!(fake.held(), [None, None]);
    }

    /// A login replaced in the Keychain is put back there though it no longer
    /// answers when asked for it: the new one isn't left under the old name.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_keychain_login_is_put_back_though_it_stops_answering() {
        let fake = FakeKeychain::new().await;
        let old = keychain_login("old");
        fake.set("item", &old);
        fake.set("mutes", "");
        let store = fake.config.claude_store();
        let was = fake.accounts.read_claude_credentials(&store).await;
        assert_eq!(was, (Some(old.clone()), None));
        let err = fake.replace_in_vain(&was, &keychain_login("new")).await;
        assert!(fake.at("silent").exists(), "it was written");
        assert_eq!(fake.held(), [Some(old), None]);
        for not in ["wouldn't take back", "signed out"] {
            assert!(!err.contains(not), "{not}: {err}");
        }
    }

    /// A switch refused because the Keychain's dialog wasn't answered in time
    /// isn't made by an answer that comes later: the login of now keeps its
    /// tokens, there and in its slot.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_switch_given_up_on_is_not_made_by_a_late_answer() {
        let fake = FakeKeychain::new().await;
        let old = keychain_login("old");
        fake.set("item", &old);
        let (identity, slot) = fake.live_beside_saved();
        fake.set("asks", "add-generic-password");
        fake.hurry();
        let refused = fake.accounts.activate(HarnessId::ClaudeCode, &slot.id);
        let err = refused.await.unwrap_err().to_string();
        assert!(err.contains("no answer within 1 seconds"), "{err}");
        fake.answer_late().await;
        assert_eq!(fake.held(), [Some(old.clone()), None]);
        assert_eq!(read_json(&fake.config.claude_config_file), Some(identity));
        *lock(&fake.accounts.inner.claude_credentials) = None;
        fake.accounts.list(false).await.unwrap();
        let id = slot_id_for(HarnessId::ClaudeCode, "acct-a");
        let saved = fake.accounts.read_slot(HarnessId::ClaudeCode, &id).unwrap();
        assert_eq!(saved.credentials, old);
        // Asked again and answered, it is made.
        let switched = fake.accounts.activate(HarnessId::ClaudeCode, &slot.id);
        switched.await.unwrap();
        let [item, _] = fake.held();
        assert_eq!(item.unwrap()["claudeAiOauth"]["refreshToken"], "rt-b");
    }

    /// Nor is an item made beside the file that was written in its place, or
    /// one deleted that was said to have stayed.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_keychain_change_given_up_on_is_not_made_later() {
        let fake = FakeKeychain::new().await;
        fake.hurry();
        let claude = fake.accounts.lock_claude().await.unwrap();
        let new = keychain_login("new");
        fake.set("asks", "add-generic-password");
        let written = fake.accounts.write_claude_credentials(&claude, &new).await;
        assert!(matches!(written, Ok(ClaudeCredsTarget::File)));
        fake.answer_late().await;
        assert_eq!(fake.held(), [None, Some(new.clone())]);

        fake.set("item", &new);
        fake.set("asks", "delete-generic-password");
        let refused = fake.accounts.remove_claude_credentials(&claude).await;
        let err = refused.unwrap_err().err.to_string();
        assert!(err.contains("Keychain delete failed: no answer"), "{err}");
        fake.answer_late().await;
        assert_eq!(fake.held(), [Some(new), None]);
    }

    /// A login the Keychain won't take back goes in the file, and the new one
    /// out of the Keychain: it isn't left there under the old one's name. The
    /// user is told, as it stays in the file until there is an item again.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_login_the_keychain_does_not_take_back_goes_in_the_file() {
        let fake = FakeKeychain::new().await;
        let old = keychain_login("old");
        fake.set("item", &old);
        fake.set("then-asks", "add-generic-password");
        fake.hurry();
        let store = fake.config.claude_store();
        let was = fake.accounts.read_claude_credentials(&store).await;
        assert_eq!(was, (Some(old.clone()), None));
        let err = fake.replace_in_vain(&was, &keychain_login("new")).await;
        fake.answer_late().await;
        assert_eq!(fake.held(), [None, Some(old.clone())]);
        let identity = fake.config.claude_config_file.display().to_string();
        let file = fake.config.claude_creds_file().display().to_string();
        for told in [&identity, "wouldn't take back", &file, "/login"] {
            assert!(err.contains(told), "{told}: {err}");
        }
        assert!(!err.contains("signed out"), "{err}");
        let read = fake.accounts.read_claude_credentials(&store).await;
        assert_eq!(read, (Some(old), None));

        let claude = fake.accounts.lock_claude().await.unwrap();
        let next = keychain_login("next");
        let written = fake.accounts.write_claude_credentials(&claude, &next).await;
        assert_eq!(written.unwrap(), ClaudeCredsTarget::File);
        assert_eq!(fake.held(), [None, Some(next.clone())]);
        // As Claude Code's own `/login` makes one.
        fake.set("item", keychain_login("again"));
        let written = fake.accounts.write_claude_credentials(&claude, &next).await;
        assert_eq!(written.unwrap(), ClaudeCredsTarget::Keychain);
    }

    /// Where what the Keychain held couldn't be read there is no login to put
    /// back, in the file neither: that Claude Code is signed out is told, not
    /// that its login is kept.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_login_that_could_not_be_read_is_not_said_to_be_kept() {
        let fake = FakeKeychain::new().await;
        fake.set_unusable("cut off");
        fake.set("then-asks", "add-generic-password");
        fake.hurry();
        let store = fake.config.claude_store();
        let was = fake.accounts.read_claude_credentials(&store).await;
        assert_eq!(was, (None, Some(KeychainWarning::Unparseable)));
        let err = fake.replace_in_vain(&was, &keychain_login("new")).await;
        fake.answer_late().await;
        let out = serde_json::json!({ "mcpOAuth": 1 });
        assert_eq!(fake.held(), [None, Some(out)]);
        let identity = fake.config.claude_config_file.display().to_string();
        for told in [&identity, "couldn't be read", "now signed out", "/login"] {
            assert!(err.contains(told), "{told}: {err}");
        }
        assert!(!err.contains("take back what it held"), "{err}");
    }

    /// A Keychain that neither takes the old login back nor lets the new one
    /// go has it under the old one's name: the user is told, and not what
    /// either is. A sign-out left there is no login of anyone's.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_login_that_is_stuck_in_the_keychain_is_told() {
        let new = keychain_login("new-secret");
        let out = serde_json::json!({ "mcpOAuth": 1 });
        let kept = "macOS Keychain may still hold the login that was just written";
        for (state, change, told) in [
            ("held", ClaudeChange::SignIn(&new), kept),
            ("none", ClaudeChange::SignIn(&new), kept),
            ("other", ClaudeChange::SignIn(&new), kept),
            ("cut off", ClaudeChange::SignIn(&new), kept),
            (
                "held",
                ClaudeChange::SignOut(Some(&out)),
                "may be signed out",
            ),
        ] {
            let case = format!("{state}: {told}");
            let fake = FakeKeychain::new().await;
            match state {
                "held" => fake.set("item", keychain_login("old-secret")),
                "none" => {}
                _ => fake.set_unusable(state),
            }
            fake.set("then-asks", "add-generic-password\ndelete-generic-password");
            fake.hurry();
            let store = fake.config.claude_store();
            let was = fake.accounts.read_claude_credentials(&store).await;
            let err = fake.change_in_vain(&was, change).await;
            fake.answer_late().await;
            let (ClaudeChange::SignIn(left) | ClaudeChange::SignOut(Some(left))) = change else {
                unreachable!("{case}");
            };
            assert_eq!(fake.held(), [Some(left.clone()), None], "{case}");
            let identity = fake.config.claude_config_file.display().to_string();
            for told in [&identity, told, "/login", "Keychain delete failed"] {
                assert!(err.contains(told), "{case}, {told}: {err}");
            }
            assert!(!err.contains("secret"), "{case}: {err}");
        }
    }

    /// A switch or a re-login with a file read in the Keychain's place would
    /// put the file's stale MCP logins over the Keychain's: it is refused, and
    /// nothing is changed.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_switch_is_refused_where_the_keychain_does_not_show_its_login() {
        for (flag, stale) in [
            ("denied", true),
            ("denied", false),
            ("silent", true),
            ("silent", false),
        ] {
            let fake = FakeKeychain::new().await;
            let live = keychain_login("live");
            let old = serde_json::json!({ "claudeAiOauth": {}, "mcpOAuth": "stale" });
            fake.set("item", &live);
            if stale {
                fake.write_file(&old);
            }
            let (identity, slot) = fake.live_beside_saved();
            fake.set(flag, "");
            let expires = now_ms() + 3_600_000;
            let again = login_tests::claude_slot("acct-a", "a@example.com", "rt-a", expires);
            let switched = fake
                .accounts
                .activate(HarnessId::ClaudeCode, &slot.id)
                .await;
            let adopted = fake.accounts.adopt_if_live(&again).await;
            for refused in [switched.err(), adopted.err()] {
                let err = refused.expect(flag).to_string();
                assert!(
                    err.contains("Couldn't change Claude's login"),
                    "{flag}: {err}"
                );
            }
            let left = [Some(live), stale.then_some(old)];
            assert_eq!(fake.held(), left, "{flag}");
            assert_eq!(read_json(&fake.config.claude_config_file), Some(identity));
            let verbs = std::fs::read_to_string(fake.at("verbs")).unwrap();
            assert!(!verbs.contains("add-generic-password"), "{flag}: {verbs}");
        }
    }

    /// An entry no one can read (cut off, or another user name's) stops no
    /// switch, re-login or first login, which replace it, with the file left
    /// as it was. Its MCP logins are stale beside an entry that was cut off,
    /// and are the live ones where this user has no entry: only then are they
    /// kept.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_login_replaces_a_keychain_entry_that_can_not_be_read() {
        for state in ["cut off", "other"] {
            for stale in [true, false] {
                for how in ["switch", "re-login", "first login"] {
                    let case = format!("{state}, {how}, stale file: {stale}");
                    let fake = FakeKeychain::new().await;
                    let old = serde_json::json!({
                        "claudeAiOauth": { "refreshToken": "old" }, "mcpOAuth": "file's"
                    });
                    fake.set_unusable(state);
                    if stale {
                        fake.write_file(&old);
                    }
                    let (_, saved) = fake.live_beside_saved();
                    let expires = now_ms() + 3_600_000;
                    let login = match how {
                        "switch" => saved,
                        _ => login_tests::claude_slot("acct-a", "a@example.com", "rt-a", expires),
                    };
                    if how == "first login" {
                        std::fs::remove_file(&fake.config.claude_config_file).unwrap();
                    }
                    let listed = fake.accounts.list(false).await.unwrap();
                    assert_eq!(listed.warnings.len(), usize::from(how != "first login"));
                    if how == "switch" {
                        let switched = fake.accounts.activate(HarnessId::ClaudeCode, &login.id);
                        switched.await.expect(&case);
                    } else {
                        fake.accounts.adopt_if_live(&login).await.expect(&case);
                    }
                    let mut wanted = login.credentials.clone();
                    if state == "other" && stale {
                        wanted["mcpOAuth"] = "file's".into();
                    }
                    let left = [Some(wanted.clone()), stale.then_some(old)];
                    assert_eq!(fake.held(), left, "{case}");
                    let store = fake.config.claude_store();
                    assert_eq!(store.account_key(), Some(login.account_key), "{case}");
                    let read = fake.accounts.read_claude_credentials(&store).await;
                    assert_eq!(read, (Some(wanted), None), "{case}");
                }
            }
        }
    }

    /// Where the identity can't be replaced after all, the new login goes from
    /// there again: another user name's leaves the file to be read as it was,
    /// one that was cut off stays signed out.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_login_is_not_left_in_place_of_an_entry_that_can_not_be_read() {
        let out = serde_json::json!({ "mcpOAuth": 1 });
        for (state, left) in [("cut off", Some(out)), ("other", None)] {
            let fake = FakeKeychain::new().await;
            let old = keychain_login("old");
            fake.set_unusable(state);
            fake.write_file(&old);
            let store = fake.config.claude_store();
            let was = fake.accounts.read_claude_credentials(&store).await;
            assert_eq!((&was.0, was.1.is_some()), (&Some(old.clone()), true));
            let err = fake.replace_in_vain(&was, &keychain_login("new")).await;
            assert_eq!(fake.held(), [left, Some(old)], "{state}");
            // Only the first is signed out by it, which is told.
            let identity = fake.config.claude_config_file.display().to_string();
            assert!(err.contains(&identity), "{state}: {err}");
            for told in ["couldn't be read", "now signed out", "/login"] {
                assert_eq!(err.contains(told), state == "cut off", "{told}: {err}");
            }
        }
    }

    /// Nor does it stop a sign-out, after which no login is left, there or in
    /// the file Claude Code read in its place, whose MCP logins stay there: and
    /// stay the live ones, with no entry made before them, where the only one
    /// is another user name's.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_sign_out_goes_past_a_keychain_entry_that_can_not_be_read() {
        for state in ["cut off", "other"] {
            for stale in [true, false] {
                let case = format!("{state}, stale file: {stale}");
                let fake = FakeKeychain::new().await;
                fake.set_unusable(state);
                if stale {
                    fake.write_file(&keychain_login("old"));
                }
                fake.live_beside_saved();
                // By the way the account is removed.
                let id = slot_id_for(HarnessId::ClaudeCode, "acct-a");
                let forgotten = fake.accounts.forget(HarnessId::ClaudeCode, &id).await;
                let listed = forgotten.expect(&case);
                assert!(listed.accounts.iter().all(|row| row.id != id), "{case}");
                let file = stale.then(|| serde_json::json!({ "mcpOAuth": 1 }));
                let item = (state == "cut off").then(|| serde_json::json!({}));
                assert_eq!(fake.held(), [item, file], "{case}");
                assert_eq!(fake.was_changed(), state == "cut off", "{case}");
                assert_eq!(fake.config.claude_store().account_key(), None, "{case}");
            }
        }
    }

    /// Signed out beside another user name's entry, again and in again: the
    /// file's MCP logins are there throughout, and go with the next login.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn mcp_logins_outlast_a_sign_out_beside_another_users_entry() {
        let fake = FakeKeychain::new().await;
        fake.set_unusable("other");
        fake.write_file(&keychain_login("old"));
        let (_, slot) = fake.live_beside_saved();
        let sign_out = || {
            fake.accounts
                .sign_out(HarnessId::ClaudeCode, None, "acct-a")
        };
        sign_out().await.unwrap();
        let out = serde_json::json!({ "mcpOAuth": 1 });
        assert_eq!(fake.held(), [None, Some(out.clone())]);
        let again = sign_out().await.unwrap_err().to_string();
        assert!(
            again.contains("changed while it was being removed"),
            "{again}"
        );
        assert_eq!(fake.held(), [None, Some(out.clone())]);
        assert!(!fake.was_changed());

        fake.accounts.adopt_if_live(&slot).await.unwrap();
        let mut wanted = slot.credentials.clone();
        wanted["mcpOAuth"] = 1.into();
        assert_eq!(fake.held(), [Some(wanted), Some(out)]);
        let live = fake.config.claude_store().account_key();
        assert_eq!(live.as_deref(), Some("acct-b"));
    }

    /// A sign-out there whose identity file can't be replaced after all leaves
    /// the file's login as it was, and the Keychain alone.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_sign_out_beside_another_users_entry_is_undone_in_the_file() {
        let fake = FakeKeychain::new().await;
        fake.set_unusable("other");
        let old = keychain_login("old");
        fake.write_file(&old);
        let store = fake.config.claude_store();
        let was = fake.accounts.read_claude_credentials(&store).await;
        assert_eq!(was, (Some(old.clone()), Some(KeychainWarning::OtherUser)));
        let out = serde_json::json!({ "mcpOAuth": 1 });
        fake.change_in_vain(&was, ClaudeChange::SignOut(Some(&out)))
            .await;
        assert_eq!(fake.held(), [None, Some(old)]);
        assert!(!fake.was_changed());
    }

    /// A slot without a login, as an older version could save one, is no way
    /// to sign out: beside another user name's entry, where a sign-out is made
    /// in the file, a switch to it changes nothing, and what is put in a
    /// login's place never goes in the file.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_switch_beside_another_users_entry_is_never_a_sign_out() {
        for empty in [serde_json::json!({}), serde_json::json!({ "mcpOAuth": 2 })] {
            let fake = FakeKeychain::new().await;
            fake.set_unusable("other");
            let old = keychain_login("old");
            fake.write_file(&old);
            let (identity, mut slot) = fake.live_beside_saved();
            slot.credentials = empty.clone();
            fake.accounts.write_slot(&slot).unwrap();
            let refused = fake.accounts.activate(HarnessId::ClaudeCode, &slot.id);
            let err = refused.await.unwrap_err().to_string();
            assert!(err.contains("no saved Claude login for b@example"), "{err}");
            assert_eq!(fake.held(), [None, Some(old.clone())], "{empty}");
            assert_eq!(read_json(&fake.config.claude_config_file), Some(identity));
            assert!(!fake.was_changed(), "{empty}");

            let claude = fake.accounts.lock_claude().await.unwrap();
            let was = fake.accounts.read_claude_credentials(&claude.store).await;
            let change = ClaudeChange::SignIn(&empty);
            let replaced = fake
                .accounts
                .replace_claude_login(&claude, &was, change, |_| {});
            replaced.await.unwrap();
            assert_eq!(fake.held(), [Some(empty), Some(old)]);
        }
    }

    /// The file's login, which is the live one beside another user name's
    /// entry, is saved before a switch puts an entry in front of it, and can
    /// be switched back to. One read in the place of an entry that is this
    /// user's may be stale, and isn't saved.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_file_login_is_saved_only_where_it_is_the_live_one() {
        let expires = now_ms() + 3_600_000;
        let live = login_tests::claude_slot("acct-a", "a@example.com", "rt-a", expires);
        let mut login = live.credentials.clone();
        login["mcpOAuth"] = 1.into();
        let saved = |fake: &FakeKeychain| {
            let slot = fake.accounts.read_slot(HarnessId::ClaudeCode, &live.id);
            slot.map(|slot| slot.credentials)
        };

        let fake = FakeKeychain::new().await;
        fake.set_unusable("other");
        fake.write_file(&login);
        let (_, other) = fake.live_beside_saved();
        assert_eq!(saved(&fake), None);
        let switched = fake.accounts.activate(HarnessId::ClaudeCode, &other.id);
        let listed = switched.await.unwrap();
        assert_eq!(saved(&fake), Some(login.clone()));
        let row = listed.accounts.iter().find(|row| row.id == live.id);
        assert!(row.is_some_and(|row| row.switchable && !row.active));
        let back = fake.accounts.activate(HarnessId::ClaudeCode, &live.id);
        back.await.unwrap();
        assert_eq!(fake.held(), [Some(login.clone()), Some(login.clone())]);
        drop(fake);

        for state in ["cut off", "denied", "silent"] {
            let fake = FakeKeychain::new().await;
            match state {
                "cut off" => fake.set_unusable(state),
                _ => {
                    fake.set("item", keychain_login("item"));
                    fake.set(state, "");
                }
            }
            fake.write_file(&login);
            fake.live_beside_saved();
            let listed = fake.accounts.list(false).await.unwrap();
            assert_eq!(saved(&fake), None, "{state}");
            let row = listed.accounts.iter().find(|row| row.id == live.id);
            assert!(
                row.is_some_and(|row| row.active && !row.switchable),
                "{state}"
            );
        }
    }

    /// A switch undone over an entry that was cut off leaves one without a
    /// login under the live account's name: the next list doesn't save that
    /// over the login its slot has.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_switch_undone_over_a_cut_off_entry_costs_no_saved_login() {
        let fake = FakeKeychain::new().await;
        fake.set_unusable("cut off");
        fake.live_beside_saved();
        let expires = now_ms() + 3_600_000;
        let live = login_tests::claude_slot("acct-a", "a@example.com", "rt-a", expires);
        fake.accounts.write_slot(&live).unwrap();
        let store = fake.config.claude_store();
        let was = fake.accounts.read_claude_credentials(&store).await;
        assert_eq!(was, (None, Some(KeychainWarning::Unparseable)));
        fake.replace_in_vain(&was, &keychain_login("new")).await;
        let out = serde_json::json!({ "mcpOAuth": 1 });
        assert_eq!(fake.held(), [Some(out.clone()), None]);
        let read = fake.accounts.read_claude_credentials(&store).await;
        assert_eq!(read, (Some(out), None), "without a warning");

        let listed = fake.accounts.list(false).await.unwrap();
        assert!(listed.accounts.iter().any(|a| a.id == live.id && a.active));
        let saved = fake.accounts.read_slot(HarnessId::ClaudeCode, &live.id);
        assert_eq!(saved.unwrap().credentials, live.credentials);
    }

    /// Nor does it save an account that has no slot one without a login: its
    /// row stays, and isn't to be switched to, whose MCP logins the next switch
    /// still finds.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_switch_undone_over_a_cut_off_entry_saves_no_empty_login() {
        let fake = FakeKeychain::new().await;
        fake.set_unusable("cut off");
        let (_, slot) = fake.live_beside_saved();
        let store = fake.config.claude_store();
        let was = fake.accounts.read_claude_credentials(&store).await;
        fake.replace_in_vain(&was, &keychain_login("new")).await;
        let out = serde_json::json!({ "mcpOAuth": 1 });
        assert_eq!(fake.held(), [Some(out), None]);

        let id = slot_id_for(HarnessId::ClaudeCode, "acct-a");
        let listed = fake.accounts.list(false).await.unwrap();
        let row = listed.accounts.iter().find(|row| row.id == id);
        assert!(row.is_some_and(|row| row.active && !row.switchable));
        let saved = fake.accounts.read_slot(HarnessId::ClaudeCode, &id);
        assert!(saved.is_none());

        let switched = fake.accounts.activate(HarnessId::ClaudeCode, &slot.id);
        switched.await.unwrap();
        let mut wanted = slot.credentials.clone();
        wanted["mcpOAuth"] = 1.into();
        assert_eq!(fake.held(), [Some(wanted), None]);
    }

    /// A login with a letter that isn't ASCII, which `security` shows in hex,
    /// is read, and written so that it is shown as it is.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_keychain_login_shown_in_hex_is_read() {
        let fake = FakeKeychain::new().await;
        let mut live = keychain_login("live");
        live["mcpOAuth"] = serde_json::json!({ "café 🐝": "\u{7f}" });
        fake.set("item", &live);
        let (_, slot) = fake.live_beside_saved();
        let store = fake.config.claude_store();
        let read = fake.accounts.read_claude_credentials(&store).await;
        assert_eq!(read, (Some(live.clone()), None));
        let switched = fake.accounts.activate(HarnessId::ClaudeCode, &slot.id);
        switched.await.unwrap();
        let mut wanted = slot.credentials.clone();
        wanted["mcpOAuth"] = live["mcpOAuth"].clone();
        assert_eq!(fake.held(), [Some(wanted), None]);
        let raw = std::fs::read(fake.at("item")).unwrap();
        assert!(raw.iter().all(|byte| (b' '..=b'~').contains(byte)));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_secret_is_parsed_as_it_is_or_in_hex() {
        let wanted = serde_json::json!({ "a": "é" });
        let hex = "7b2261223a22c3a9227d";
        let upper = hex.to_uppercase();
        for shown in [r#"{"a":"é"}"#, r#"{"a":"\u00e9"}"#, hex, upper.as_str()] {
            let parsed = keychain::parse_secret(shown);
            assert_eq!(parsed, Some(wanted.clone()), "{shown}");
        }
        // Cut off, an odd digit, no UTF-8, no hex, nothing.
        let cut = &hex[..hex.len() - 2];
        let not_text = "7b2261223a22c3227d";
        for shown in [r#"{"a":"#, cut, &hex[1..], not_text, "é", "zz", ""] {
            assert_eq!(keychain::parse_secret(shown), None, "{shown}");
        }
        // JSON, but no object: as it is, and the hex of `12`, `[]` and `null`.
        let plain = ["null", "123", "303132", r#""str""#, "[]", "true"];
        for shown in plain.into_iter().chain(["3132", "5b5d", "6e756c6c"]) {
            assert_eq!(keychain::parse_secret(shown), None, "{shown}");
        }
        assert_eq!(keychain::parse_secret("7b7d"), Some(serde_json::json!({})));
    }

    /// However the JSON it came from was laid out, a login is written in what
    /// `security -w` shows as it is.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_secret_is_written_in_printable_ascii() {
        let laid_out = "{\n\t\"a\": \"é\\n\\t\\u0001\u{7f}🐝\",\r\n  \"b\": [1, {}]\n}";
        let wanted: serde_json::Value = serde_json::from_str(laid_out).unwrap();
        let printed = keychain::printable(&wanted);
        assert!(
            printed.bytes().all(|byte| (b' '..=b'~').contains(&byte)),
            "{printed}"
        );
        assert_eq!(keychain::parse_secret(&printed), Some(wanted));
    }

    /// The Keychain is asked for the item of the system's user where `USER`
    /// doesn't say who that is, not for `unknown`'s, which would have this
    /// user's own taken for another's.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_keychain_user_is_the_systems_where_none_is_set() {
        let set = keychain::account_of(Some("ada".into()));
        assert_eq!(set, "ada");
        let id = std::process::Command::new("id")
            .arg("-un")
            .output()
            .unwrap();
        // One without a name has none to give either.
        let system = match id.status.success() {
            true => String::from_utf8(id.stdout).unwrap().trim().to_string(),
            false => "unknown".to_string(),
        };
        for unset in [None, Some(String::new())] {
            assert_eq!(keychain::account_of(unset.clone()), system, "{unset:?}");
        }
    }

    /// What `security` said is waited for no longer than a moment once it has
    /// ended, and not read without end.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_keychain_change_that_ended_is_not_waited_for() {
        let fake = FakeKeychain::new().await;
        fake.set("item", "{}");
        fake.set("readonly", "no".repeat(10_000));
        fake.set("lingers", "");
        let claude = fake.accounts.lock_claude().await.unwrap();
        let began = Instant::now();
        let refused = fake.accounts.remove_claude_credentials(&claude).await;
        assert!(began.elapsed() < Duration::from_secs(10));
        let err = refused.unwrap_err().err.to_string();
        assert!(err.contains("Keychain delete failed: nono"), "{err}");
        assert!(err.len() < 9_000, "{}", err.len());
        fake.set("readonly", "refused");
        let began = Instant::now();
        let refused = fake.accounts.remove_claude_credentials(&claude).await;
        assert!(began.elapsed() < Duration::from_secs(10));
        let err = refused.unwrap_err().err.to_string();
        assert!(err.contains("Keychain delete failed: refused"), "{err}");
    }

    /// Where the login can't go in the file either, an older one that is there
    /// isn't left to be read in the Keychain's place.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn an_older_file_is_not_uncovered_by_a_login_that_is_not_put_back() {
        let fake = FakeKeychain::new().await;
        // So deep that the file can be there, and the longer name it is
        // written by first can't: for no user, root neither.
        let deep = libc::PATH_MAX as usize - 1 - "/.credentials.json".len();
        let mut dir = fake.dir.path().canonicalize().unwrap();
        while dir.as_os_str().len() + 1 < deep {
            let left = deep - dir.as_os_str().len() - 1;
            dir.push("d".repeat(left.min(200)));
        }
        std::fs::create_dir_all(&dir).unwrap();
        let mut claude = fake.accounts.lock_claude().await.unwrap();
        claude.store.sign_in_dir = dir;
        let file = claude.store.creds_file();
        std::fs::write(&file, keychain_login("stale").to_string()).unwrap();
        let new = keychain_login("new");
        fake.set("item", &new);
        fake.set("asks", "add-generic-password");
        fake.hurry();
        let was = (Some(keychain_login("old")), None);
        let put_back = fake.accounts.restore_claude_credentials(
            &claude,
            &was,
            &new,
            ClaudeCredsTarget::Keychain,
        );
        let err = put_back.await.unwrap_err().to_string();
        assert!(err.contains("so Claude Code is now signed out"), "{err}");
        assert!(!file.exists());
        assert_eq!(fake.held(), [None, None]);
    }

    /// Where that one can't be taken away either, it is said that it may be
    /// used.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn an_older_file_that_stays_is_told() {
        let fake = FakeKeychain::new().await;
        let claude = fake.accounts.lock_claude().await.unwrap();
        // Neither written over nor removed: for no user, root neither.
        std::fs::create_dir(fake.config.claude_creds_file()).unwrap();
        let new = keychain_login("new-secret");
        fake.set("item", &new);
        fake.set("asks", "add-generic-password");
        fake.hurry();
        let was = (Some(keychain_login("old-secret")), None);
        let put_back = fake.accounts.restore_claude_credentials(
            &claude,
            &was,
            &new,
            ClaudeCredsTarget::Keychain,
        );
        let err = put_back.await.unwrap_err().to_string();
        for told in ["Claude Code may now use an older login", "/login"] {
            assert!(err.contains(told), "{told}: {err}");
        }
        for not in ["now signed out", "secret"] {
            assert!(!err.contains(not), "{not}: {err}");
        }
        assert_eq!(fake.held(), [None, None]);
    }

    /// Where there was no login before, what is written is taken away from the
    /// Keychain and the file: the one that refuses is told, and only that one.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_login_that_is_not_taken_away_is_told_by_where_it_is() {
        for target in [ClaudeCredsTarget::File, ClaudeCredsTarget::Keychain] {
            for (item_stays, file_stays) in [(true, false), (false, true), (true, true)] {
                let case = format!("{target:?}, item: {item_stays}, file: {file_stays}");
                let fake = FakeKeychain::new().await;
                let claude = fake.accounts.lock_claude().await.unwrap();
                let new = keychain_login("new-secret");
                fake.set("item", &new);
                if item_stays {
                    fake.set("readonly", "refused");
                }
                let file = fake.config.claude_creds_file();
                match file_stays {
                    true => std::fs::create_dir(&file).unwrap(),
                    false => fake.write_file(&new),
                }
                let put_back =
                    fake.accounts
                        .restore_claude_credentials(&claude, &(None, None), &new, target);
                let err = put_back.await.unwrap_err().to_string();
                assert_eq!(fake.held(), [item_stays.then_some(new), None], "{case}");
                assert_eq!(file.exists(), file_stays, "{case}");

                let file = file.display().to_string();
                let places = match (item_stays, file_stays) {
                    (true, true) => format!("macOS Keychain and {file}"),
                    (true, false) => "macOS Keychain".to_string(),
                    (false, _) => file.clone(),
                };
                let told = format!("so {places} may still hold the login that was just written");
                assert!(err.contains(&told), "{case}: {err}");
                assert_eq!(err.contains("Keychain"), item_stays, "{case}: {err}");
                assert_eq!(err.contains(&file), file_stays, "{case}: {err}");
                assert!(err.contains("/login"), "{case}: {err}");
                assert!(!err.contains("secret"), "{case}: {err}");
            }
        }
    }

    /// The file still has the login of before a switch, which is read again
    /// once this user's entry is gone, with another user name's there or none:
    /// it isn't saved as the account's that was switched to, though it expires
    /// later or that one has no slot.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_file_login_of_before_a_switch_is_not_saved_for_the_new_account() {
        for entry in ["other", "none"] {
            for saved in [true, false] {
                let case = format!("{entry}, saved: {saved}");
                let fake = FakeKeychain::new().await;
                fake.set_unusable("other");
                let expires = now_ms() + 7_200_000;
                let before = login_tests::claude_slot("acct-a", "a@example.com", "rt-a", expires);
                fake.write_file(&before.credentials);
                let (_, slot) = fake.live_beside_saved();
                let switched = fake.accounts.activate(HarnessId::ClaudeCode, &slot.id);
                switched.await.expect(&case);
                fake.unset("item");
                if entry == "none" {
                    fake.unset("other");
                }
                let file = |slot: &Slot| {
                    let dir = fake.accounts.slots_dir(HarnessId::ClaudeCode).unwrap();
                    dir.join(format!("{}.json", slot.id))
                };
                if !saved {
                    std::fs::remove_file(file(&slot)).unwrap();
                }
                assert_eq!(fake.held(), [None, Some(before.credentials.clone())]);

                *lock(&fake.accounts.inner.claude_credentials) = None;
                let listed = fake.accounts.list(false).await.unwrap();
                let held = |slot: &Slot| {
                    let slot = fake.accounts.read_slot(HarnessId::ClaudeCode, &slot.id);
                    slot.map(|slot| slot.credentials)
                };
                let kept = saved.then(|| slot.credentials.clone());
                assert_eq!(held(&slot), kept, "{case}");
                assert_eq!(held(&before), Some(before.credentials.clone()), "{case}");
                let row = listed.accounts.iter().find(|row| row.id == slot.id);
                assert!(
                    row.is_some_and(|row| row.active && row.switchable == saved),
                    "{case}"
                );
            }
        }
    }

    /// A login that is stuck in the Keychain under the name of the one before
    /// isn't saved as that one's, which can still be switched back to.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_login_that_is_stuck_is_not_saved_for_the_account_before() {
        let fake = FakeKeychain::new().await;
        let expires = now_ms() + 1_800_000;
        let before = login_tests::claude_slot("acct-a", "a@example.com", "rt-a", expires);
        fake.set("item", &before.credentials);
        let (_, slot) = fake.live_beside_saved();
        fake.accounts.list(false).await.unwrap();
        let held = |slot: &Slot| {
            let slot = fake.accounts.read_slot(HarnessId::ClaudeCode, &slot.id);
            slot.map(|slot| slot.credentials)
        };
        assert_eq!(held(&before), Some(before.credentials.clone()));

        fake.set("then-asks", "add-generic-password\ndelete-generic-password");
        fake.hurry();
        let store = fake.config.claude_store();
        let was = fake.accounts.read_claude_credentials(&store).await;
        let err = fake.replace_in_vain(&was, &slot.credentials).await;
        fake.answer_late().await;
        assert!(err.contains("macOS Keychain may still hold"), "{err}");
        assert_eq!(fake.held(), [Some(slot.credentials.clone()), None]);
        assert_eq!(store.account_key().as_deref(), Some("acct-a"));

        fake.accounts.list(false).await.unwrap();
        assert_eq!(held(&before), Some(before.credentials.clone()));
        assert_eq!(held(&slot), Some(slot.credentials.clone()));

        let back = fake.accounts.activate(HarnessId::ClaudeCode, &before.id);
        back.await.unwrap();
        assert_eq!(fake.held(), [Some(before.credentials.clone()), None]);
        assert_eq!(held(&slot), Some(slot.credentials));
    }

    /// A login that was skipped stays so while the Keychain gives none, and
    /// once the slot it is of is gone, until the account has its own.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_skipped_login_is_not_forgotten_while_the_keychain_shows_none() {
        let fake = FakeKeychain::new().await;
        let (_, other) = fake.live_beside_saved();
        fake.set_unusable("other");
        fake.write_file(&other.credentials);
        let own = slot_id_for(HarnessId::ClaudeCode, "acct-a");
        let skipped = Some(SkippedClaudeLogin::new(&own, "rt-b"));
        let remembered = || lock(&fake.accounts.inner.skipped_claude).clone();
        let saved = || fake.accounts.read_slot(HarnessId::ClaudeCode, &own);
        let relist = async || {
            *lock(&fake.accounts.inner.claude_credentials) = None;
            fake.accounts.list(false).await.unwrap()
        };
        relist().await;
        assert_eq!(remembered(), skipped);
        fake.unset("other");

        for state in ["silent", "denied", "cut off"] {
            match state {
                "cut off" => fake.set_unusable(state),
                _ => fake.set("item", keychain_login("rt-a")),
            }
            if state != "cut off" {
                fake.set(state, "");
            }
            // Without the file's login, which would keep it by itself.
            fake.write_file(&serde_json::json!({}));
            let listed = relist().await;
            assert_eq!(listed.warnings.len(), 1, "{state}");
            assert_eq!(remembered(), skipped, "{state}");
            fake.unset("item");
            if state != "cut off" {
                fake.unset(state);
            }
        }

        fake.write_file(&other.credentials);
        *lock(&fake.accounts.inner.claude_credentials) = None;
        let removed = fake.accounts.forget(HarnessId::ClaudeCode, &other.id).await;
        let removed = removed.unwrap();
        let row = removed.accounts.iter().find(|row| row.id == own).unwrap();
        assert!(row.active && !row.switchable && row.saved_at.is_none());
        assert!(saved().is_none());

        fake.set("item", keychain_login("rt-a"));
        relist().await;
        assert_eq!(saved().unwrap().credentials, keychain_login("rt-a"));
        assert_eq!(remembered(), None);
    }

    /// Nor is it while no account is named, for which the Keychain isn't asked:
    /// it may have the login still, under the same name again later. It is once
    /// one is named and the Keychain and the file have none.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_skipped_login_is_not_forgotten_while_no_account_is_named() {
        let fake = FakeKeychain::new().await;
        let (identity, other) = fake.live_beside_saved();
        fake.set("item", &other.credentials);
        let own = slot_id_for(HarnessId::ClaudeCode, "acct-a");
        let skipped = Some(SkippedClaudeLogin::new(&own, "rt-b"));
        let remembered = || lock(&fake.accounts.inner.skipped_claude).clone();
        let saved = || fake.accounts.read_slot(HarnessId::ClaudeCode, &own);
        let relist = async || {
            *lock(&fake.accounts.inner.claude_credentials) = None;
            fake.accounts.list(false).await.unwrap();
        };
        let removed = fake.accounts.forget(HarnessId::ClaudeCode, &other.id).await;
        removed.unwrap();
        assert_eq!(remembered(), skipped);

        let file = &fake.config.claude_config_file;
        for named in [Some("{}"), None] {
            match named {
                Some(named) => std::fs::write(file, named).unwrap(),
                None => std::fs::remove_file(file).unwrap(),
            }
            fake.unset("verbs");
            relist().await;
            assert!(!fake.at("verbs").exists(), "{named:?}");
            assert_eq!(remembered(), skipped, "{named:?}");

            std::fs::write(file, identity.to_string()).unwrap();
            relist().await;
            assert!(fake.at("verbs").exists(), "{named:?}");
            assert_eq!(remembered(), skipped, "{named:?}");
            assert!(saved().is_none(), "{named:?}");
        }

        fake.unset("item");
        relist().await;
        assert_eq!(remembered(), None);
        assert!(!fake.config.skipped_claude_file().exists());
    }

    /// A slot's login that comes to be live under another account's name, by
    /// the credentials file, isn't saved for that one though the slot was
    /// removed while the Keychain wouldn't show its own, or right after a list
    /// that had seen it.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_removed_login_is_not_saved_once_the_keychain_has_none() {
        for denied in [true, false] {
            let fake = FakeKeychain::new().await;
            let (_, other) = fake.live_beside_saved();
            let live = keychain_login("rt-a");
            let own = slot_id_for(HarnessId::ClaudeCode, "acct-a");
            let skipped = Some(SkippedClaudeLogin::new(&own, "rt-b"));
            let remembered = || lock(&fake.accounts.inner.skipped_claude).clone();
            let saved = || {
                let slot = fake.accounts.read_slot(HarnessId::ClaudeCode, &own);
                slot.map(|slot| slot.credentials)
            };
            let relist = async || {
                *lock(&fake.accounts.inner.claude_credentials) = None;
                fake.accounts.list(false).await.unwrap()
            };
            fake.set("item", &live);
            fake.write_file(&other.credentials);
            if denied {
                fake.set("denied", "");
            } else {
                fake.accounts.list(false).await.unwrap();
                fake.unset("item");
            }
            let kept = (!denied).then(|| live.clone());
            assert_eq!(saved(), kept, "denied: {denied}");
            assert_eq!(remembered(), None, "denied: {denied}");

            let removed = fake.accounts.forget(HarnessId::ClaudeCode, &other.id).await;
            assert_eq!(removed.unwrap().warnings.len(), usize::from(denied));
            let gone = fake.accounts.read_slot(HarnessId::ClaudeCode, &other.id);
            assert!(gone.is_none(), "denied: {denied}");
            assert_eq!(remembered(), skipped, "denied: {denied}");

            if denied {
                fake.unset("denied");
                fake.unset("item");
            }
            for _ in 0..2 {
                let listed = relist().await;
                assert!(listed.warnings.is_empty(), "denied: {denied}");
                assert_eq!(saved(), kept, "denied: {denied}");
                assert_eq!(remembered(), skipped, "denied: {denied}");
            }

            // Its own is saved, and what was skipped forgotten.
            fake.set("item", &live);
            relist().await;
            assert_eq!(saved(), Some(live), "denied: {denied}");
            assert_eq!(remembered(), None, "denied: {denied}");
        }
    }

    /// Nor is any of several whose slots went one after the other, by removal or
    /// a new sign-in, while the Keychain wouldn't show its login or had the
    /// first one's: that one stays known, and so does the file's, for an engine
    /// started since too.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn no_login_of_several_slots_that_went_is_saved() {
        for denied in [true, false] {
            for signed_in in [true, false] {
                let case = format!("denied: {denied}, signed in: {signed_in}");
                let mut fake = FakeKeychain::new().await;
                let (token_url, _server) = login_tests::token_server().await;
                fake.accounts = login_tests::loopback_accounts_of(fake.config.clone(), token_url);
                let (_, first) = fake.live_beside_saved();
                let expires = now_ms() + 3_600_000;
                let second =
                    login_tests::claude_slot("acct-new", "new@example.com", "rt-new", expires);
                fake.accounts.write_slot(&second).unwrap();
                fake.write_file(&second.credentials);
                let own = slot_id_for(HarnessId::ClaudeCode, "acct-a");
                let skipped = SkippedClaudeLogin::new(&own, "rt-b");
                let mut both = skipped.clone();
                both.add_refresh("rt-new");
                let remembered =
                    |accounts: &AgentAccounts| lock(&accounts.inner.skipped_claude).clone();
                let saved = || {
                    let slot = fake.accounts.read_slot(HarnessId::ClaudeCode, &own);
                    slot.map(|slot| slot.credentials)
                };
                let relist = async |accounts: &AgentAccounts| {
                    *lock(&accounts.inner.claude_credentials) = None;
                    accounts.list(false).await.unwrap()
                };

                if denied {
                    fake.set("item", keychain_login("rt-a"));
                    fake.set("denied", "");
                } else {
                    fake.set("item", &first.credentials);
                }
                relist(&fake.accounts).await;
                let seen = (!denied).then(|| skipped.clone());
                assert_eq!(remembered(&fake.accounts), seen, "{case}");
                let removed = fake.accounts.forget(HarnessId::ClaudeCode, &first.id).await;
                removed.expect(&case);
                assert_eq!(remembered(&fake.accounts), Some(skipped), "{case}");
                if signed_in {
                    login_tests::sign_in_new_account(&fake.accounts).await;
                } else {
                    let removed = fake
                        .accounts
                        .forget(HarnessId::ClaudeCode, &second.id)
                        .await;
                    removed.expect(&case);
                }
                assert_eq!(remembered(&fake.accounts), Some(both.clone()), "{case}");

                let listed = relist(&fake.accounts).await;
                assert_eq!(listed.warnings.len(), usize::from(denied), "{case}");
                assert_eq!(saved(), None, "{case}");
                assert_eq!(remembered(&fake.accounts), Some(both.clone()), "{case}");

                if denied {
                    fake.unset("denied");
                }
                fake.unset("item");
                let restarted = AgentAccounts::new(fake.config.clone());
                for accounts in [&fake.accounts, &fake.accounts, &restarted] {
                    let listed = relist(accounts).await;
                    assert!(listed.warnings.is_empty(), "{case}");
                    assert_eq!(saved(), None, "{case}");
                    assert_eq!(remembered(accounts), Some(both.clone()), "{case}");
                }

                // Its own is saved, and all that was skipped forgotten.
                fake.set("item", keychain_login("rt-a"));
                relist(&fake.accounts).await;
                assert_eq!(saved(), Some(keychain_login("rt-a")), "{case}");
                assert_eq!(remembered(&fake.accounts), None, "{case}");
                assert!(!fake.config.skipped_claude_file().exists(), "{case}");
            }
        }
    }

    /// What a new sign-in replaces stays remembered by the list after it, though
    /// one right before had seen the Keychain's own login, which is gone since.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_replaced_login_is_not_forgotten_by_a_keychain_read_of_before() {
        let mut fake = FakeKeychain::new().await;
        let (token_url, _server) = login_tests::token_server().await;
        fake.accounts = login_tests::loopback_accounts_of(fake.config.clone(), token_url);
        fake.live_beside_saved();
        let other = login_tests::claude_slot("acct-new", "new@example.com", "rt-new", i64::MAX);
        fake.accounts.write_slot(&other).unwrap();
        fake.write_file(&other.credentials);
        let live = keychain_login("rt-a");
        fake.set("item", &live);
        fake.accounts.list(false).await.unwrap();
        let own = slot_id_for(HarnessId::ClaudeCode, "acct-a");
        let saved = || {
            let slot = fake.accounts.read_slot(HarnessId::ClaudeCode, &own);
            slot.map(|slot| slot.credentials)
        };
        assert_eq!(saved(), Some(live.clone()));

        fake.unset("item");
        login_tests::sign_in_new_account(&fake.accounts).await;
        let skipped = Some(SkippedClaudeLogin::new(&own, "rt-new"));
        for _ in 0..2 {
            fake.accounts.list(false).await.unwrap();
            assert_eq!(*lock(&fake.accounts.inner.skipped_claude), skipped);
            assert_eq!(saved(), Some(live.clone()));
            *lock(&fake.accounts.inner.claude_credentials) = None;
        }
    }

    /// The file goes though the Keychain won't delete its item, which is said.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_credentials_file_is_removed_though_the_keychain_refuses() {
        let fake = FakeKeychain::new().await;
        let claude = fake.accounts.lock_claude().await.unwrap();
        let login = keychain_login("new");
        fake.set("item", &login);
        fake.write_file(&login);
        for (says, told) in [("refused", "refused"), ("", "unknown error")] {
            fake.set("readonly", says);
            fake.write_file(&login);
            let refused = fake.accounts.remove_claude_credentials(&claude).await;
            let err = refused.unwrap_err().err.to_string();
            let told = format!("Keychain delete failed: {told}");
            assert!(err.contains(&told), "{err}");
            assert_eq!(fake.held(), [Some(login.clone()), None]);
        }
        fake.unset("readonly");
        fake.write_file(&login);
        fake.accounts
            .remove_claude_credentials(&claude)
            .await
            .unwrap();
        assert_eq!(fake.held(), [None, None]);
    }

    /// A sign-out by a file read in the Keychain's place would strip the stale
    /// one, or put its MCP logins over the Keychain's: it is refused, and
    /// nothing is changed.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_sign_out_is_refused_where_the_keychain_does_not_show_its_login() {
        for (flag, stale) in [
            ("denied", true),
            ("denied", false),
            ("silent", true),
            ("silent", false),
        ] {
            let fake = FakeKeychain::new().await;
            let (live, old) = (keychain_login("live"), keychain_login("stale"));
            fake.set("item", &live);
            if stale {
                fake.write_file(&old);
            }
            let identity = serde_json::json!({ "oauthAccount": { "accountUuid": "acct-a" } });
            std::fs::write(&fake.config.claude_config_file, identity.to_string()).unwrap();
            fake.set(flag, "");
            let refused = fake
                .accounts
                .sign_out(HarnessId::ClaudeCode, None, "acct-a")
                .await;
            let err = refused.unwrap_err().to_string();
            assert!(err.contains("Couldn't sign Claude out"), "{flag}: {err}");
            assert_eq!(fake.held(), [Some(live), stale.then_some(old)], "{flag}");
            assert_eq!(read_json(&fake.config.claude_config_file), Some(identity));
            let verbs = std::fs::read_to_string(fake.at("verbs")).unwrap();
            assert!(!verbs.contains("add-generic-password"), "{flag}: {verbs}");
        }
    }

    #[test]
    fn codex_reset_credits_include_only_available_codex_resets() {
        let body = serde_json::json!({
            "available_count": 2,
            "credits": [
                {
                    "id": "credit-1",
                    "reset_type": "codex_rate_limits",
                    "status": "available",
                    "title": "Full reset (Weekly + 5 hr)",
                    "expires_at": "2026-10-04T02:01:00Z"
                },
                { "id": "credit-2", "reset_type": "future_type", "status": "available" },
                { "id": "credit-3", "reset_type": "codex_rate_limits", "status": "redeemed" }
            ]
        });
        let parsed = parse_codex_reset_credits(&body).unwrap();
        assert_eq!(parsed.available_count, 1);
        assert_eq!(parsed.credits.len(), 1);
        assert_eq!(parsed.credits[0].id, "credit-1");
        assert_eq!(parsed.credits[0].title, "Full reset (Weekly + 5 hr)");
        assert_eq!(
            parsed.credits[0].expires_at,
            Some("2026-10-04T02:01:00Z".parse().unwrap())
        );
    }

    #[test]
    fn codex_reset_auth_rejects_an_account_mismatch() {
        let claims = serde_json::json!({
            "email": "alice@example.com",
            "https://api.openai.com/auth": { "chatgpt_account_id": "account-alice" }
        });
        let id_token = format!("x.{}.x", BASE64_URL.encode(claims.to_string()));
        let credentials = serde_json::json!({
            "tokens": {
                "id_token": id_token,
                "access_token": "access-token",
                "account_id": "account-bob"
            }
        });
        let detected = parse_codex_auth(credentials.clone()).unwrap();
        let mut slot = Slot {
            id: slot_id_for(HarnessId::Codex, &detected.account_key),
            harness: HarnessId::Codex,
            account_key: detected.account_key,
            profile: detected.profile,
            credentials,
            claude_config: None,
            saved_at: 0,
            created_at: None,
            store_key: None,
        };
        assert!(codex_slot_auth(&slot).is_err());
        slot.credentials["tokens"]["account_id"] = serde_json::json!("account-alice");
        assert_eq!(codex_slot_auth(&slot).unwrap().1, "account-alice");
    }

    #[test]
    fn plan_labels() {
        assert_eq!(
            claude_plan(Some("claude_max"), Some("default_claude_max_20x")).as_deref(),
            Some("Max 20×")
        );
        assert_eq!(
            claude_plan(Some("claude_pro"), None).as_deref(),
            Some("Pro")
        );
        assert_eq!(
            claude_plan(Some("claude_team"), Some("weird")).as_deref(),
            Some("Team")
        );
        assert_eq!(claude_plan(Some("free"), None), None);
        assert_eq!(codex_plan(Some("plus")).as_deref(), Some("ChatGPT Plus"));
        assert_eq!(codex_plan(Some("free")).as_deref(), Some("ChatGPT Free"));
        assert_eq!(codex_plan(None), None);
    }

    #[test]
    fn codex_window_labels_track_the_window_span() {
        // Codex free tier: one 30-day window (observed live:
        // limit_window_seconds = 2_592_000) — NOT a week.
        assert_eq!(codex_window_label(2_592_000), "Month");
        // Plus: 5-hour primary + weekly secondary.
        assert_eq!(codex_window_label(18_000), "Session");
        assert_eq!(codex_window_label(604_800), "Week");
        // Unknown/absent span falls back to the shortest label.
        assert_eq!(codex_window_label(0), "Session");
    }

    #[test]
    fn claude_usage_windows_map_buckets_and_percent() {
        let body = serde_json::json!({
            "five_hour": { "utilization": 6.0, "resets_at": "2026-04-08T18:59:59Z" },
            "seven_day": { "utilization": 35.0, "resets_at": "2026-04-14T16:59:59Z" },
            "extra_usage": { "is_enabled": true },
        });
        let snapshot = claude_usage_windows(&body).expect("windows");
        assert_eq!(snapshot.plan_label, None);
        let labels: Vec<_> = snapshot.windows.iter().map(|w| w.label.as_str()).collect();
        assert_eq!(labels, ["Session", "Week"]);
        assert!((snapshot.windows[0].used_fraction - 0.06).abs() < 1e-6);
        assert!((snapshot.windows[1].used_fraction - 0.35).abs() < 1e-6);
        assert_eq!(
            snapshot.windows[1].resets_at,
            Some(
                "2026-04-14T16:59:59Z"
                    .parse::<chrono::DateTime<Utc>>()
                    .unwrap()
            )
        );
    }

    #[test]
    fn claude_usage_windows_none_without_any_bucket() {
        // A 200 with only `extra_usage` (no rate windows) is not a snapshot —
        // the UI then says "Usage unavailable" instead of showing nothing.
        assert!(claude_usage_windows(&serde_json::json!({ "extra_usage": {} })).is_none());
        assert!(claude_usage_windows(&serde_json::json!({ "five_hour": {} })).is_none());
    }

    #[test]
    fn cursor_buckets_read_cursors_own_percentages_not_spend_over_limit() {
        // Observed Pro+ payload: $570 of bonus spend on a $70 allowance.
        let body = serde_json::json!({
            "billingCycleEnd": "1794158314000",
            "planUsage": {
                "totalSpend": 63989, "includedSpend": 7000, "bonusSpend": 56989,
                "limit": 7000,
                "autoPercentUsed": 48.918, "apiPercentUsed": 48.064,
                "totalPercentUsed": 48.847,
            },
        });
        let windows = cursor_bucket_windows(&body);
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0].label, "Cursor");
        assert!((windows[0].used_fraction - 0.48918).abs() < 1e-4);
        assert_eq!(windows[1].label, "Other");
        assert!((windows[1].used_fraction - 0.48064).abs() < 1e-4);
        assert!(windows[0].resets_at.is_some());
        assert!(cursor_bucket_windows(&serde_json::json!({ "planUsage": {} })).is_empty());
    }

    #[test]
    fn cursor_grok_window_is_weekly_percent() {
        let window = cursor_grok_window(&serde_json::json!({
            "usagePercent": 0.177784,
            "nextResetTimestampUtc": "2026-11-04T18:46:22.484Z",
        }))
        .expect("window");
        assert_eq!(window.label, "Grok");
        assert!((window.used_fraction - 0.00177784).abs() < 1e-7);
        assert_eq!(window.resets_at.unwrap().timestamp(), 1_793_817_982);
        assert!(cursor_grok_window(&serde_json::json!({})).is_none());
    }

    #[test]
    fn cursor_usage_window_derives_percent_from_spend_not_total_percent() {
        // Real payload flavor (observed shape): proto3 JSON with string int64
        // cycle bounds. `totalPercentUsed` (11.53) contradicts the derived
        // 28846/40000 = 72.1% that Cursor's own UI narrates — derive.
        let body = serde_json::json!({
            "billingCycleStart": "1768399334000",
            "billingCycleEnd": "1771077734000",
            "planUsage": {
                "totalSpend": 28846,
                "includedSpend": 23222,
                "bonusSpend": 5624,
                "remaining": 11154,
                "limit": 40000,
                "totalPercentUsed": 11.5384,
            },
            "displayMessage": "You've used 72% of your included usage",
        });
        let window = cursor_usage_window(&body).expect("window");
        assert_eq!(window.label, "Month");
        assert!((window.used_fraction - 0.72115).abs() < 1e-5);
        assert_eq!(
            window.resets_at,
            Some(chrono::DateTime::<Utc>::from_timestamp_millis(1_771_077_734_000).unwrap())
        );
    }

    #[test]
    fn cursor_usage_window_absent_limit_is_unusable_not_zero() {
        // proto3 JSON omits zero-valued fields: an account with no usage-based
        // spend simply lacks `limit` — never render a synthetic 0% bar.
        assert!(cursor_usage_window(&serde_json::json!({ "planUsage": {} })).is_none());
        assert!(cursor_usage_window(&serde_json::json!({ "planUsage": { "limit": 0 } })).is_none());
    }

    #[test]
    fn cursor_usage_window_no_spend_is_zero_percent() {
        let window = cursor_usage_window(&serde_json::json!({
            "billingCycleEnd": 1771077734000i64,
            "planUsage": { "limit": 40000 },
        }))
        .expect("window");
        assert_eq!(window.used_fraction, 0.0);
    }

    #[test]
    fn cursor_auth_parses_and_gates_on_expiry() {
        // The SDK's StoredSdkCredentials shape (credential-store.d.ts, 1.0.28).
        let live = serde_json::json!({
            "version": 1,
            "backendUrl": "https://api2.cursor.sh",
            "apiKey": "key_abc123",
            "apiKeyExpiresAtMs": now_ms() + 86_400_000,
            "email": "dev@example.com",
            "createdAtMs": now_ms() - 1000,
        });
        let detected = parse_cursor_auth(live.clone()).expect("parses");
        assert_eq!(detected.account_key, "dev@example.com");
        assert_eq!(detected.profile.email, "dev@example.com");
        assert_eq!(detected.profile.auth_kind, AgentAuthKind::Oauth);
        assert!(
            detected
                .profile
                .plan
                .as_deref()
                .unwrap()
                .starts_with("Key expires")
        );
        assert!(cursor_key_usable(&live));

        let expired = serde_json::json!({
            "version": 1,
            "apiKey": "key_abc123",
            "apiKeyExpiresAtMs": now_ms() - 1000,
        });
        let detected = parse_cursor_auth(expired.clone()).expect("expired still detects");
        assert_eq!(detected.profile.plan.as_deref(), Some("Key expired"));
        // No email → keyed (and labeled) off the key itself, codex-api-key style.
        assert!(detected.account_key.starts_with("api-key:"));
        assert!(!cursor_key_usable(&expired));

        // No expiry field = never expires.
        assert!(cursor_key_usable(&serde_json::json!({"apiKey": "k"})));
        assert!(parse_cursor_auth(serde_json::json!({"version": 1})).is_none());
    }

    #[test]
    fn cursor_shim_output_scan() {
        let output = concat!(
            "npm warn something unrelated\n",
            "{\"ev\":\"auth-url\",\"url\":\"https://cursor.com/loginDeepControl?challenge=x\"}\n",
        );
        assert_eq!(
            scan_cursor_url(output).as_deref(),
            Some("https://cursor.com/loginDeepControl?challenge=x")
        );
        assert_eq!(scan_cursor_url("no frames here"), None);
        // Only a Cursor https page is ever opened on the requesting device.
        for url in [
            "https://evil.example/loginDeepControl?challenge=x",
            "https://cursor.com.evil.example/loginDeepControl",
            "http://cursor.com/loginDeepControl",
            "https://user@cursor.com/loginDeepControl",
            "https://cursor.com:8443/loginDeepControl",
            "javascript:alert(1)",
        ] {
            let frame = format!("{}\n", serde_json::json!({ "ev": "auth-url", "url": url }));
            assert_eq!(scan_cursor_url(&frame), None, "{url}");
        }
        assert!(
            scan_cursor_url(
                "{\"ev\":\"auth-url\",\"url\":\"https://www.cursor.com/loginDeepControl?c=1\"}\n"
            )
            .is_some()
        );
        assert_eq!(
            scan_shim_fatal("{\"ev\":\"fatal\",\"message\":\"cursor login failed: boom\"}\n")
                .as_deref(),
            Some("cursor login failed: boom")
        );
    }

    #[test]
    fn openai_url_scan() {
        assert_eq!(
            scan_openai_url("open https://auth.openai.com/authorize?x=1 in your browser\n")
                .as_deref(),
            Some("https://auth.openai.com/authorize?x=1")
        );
        assert_eq!(scan_openai_url("nothing here"), None);
        for output in [
            "open https://auth.openai.com.evil.example/authorize?x=1",
            "open https://auth.openai.com@evil.example/authorize?x=1",
            "open https://auth.openai.com:8443/authorize?x=1",
            "open http://auth.openai.com/authorize?x=1",
        ] {
            assert_eq!(scan_openai_url(output), None, "{output}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn noop_browser_script_is_stable_and_executable() {
        let root = tempfile::tempdir().expect("tempdir");
        let path = ensure_noop_browser(root.path()).expect("script");
        assert!(path.ends_with(".noop-browser"));
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "#!/bin/sh\nexit 0\n"
        );
        {
            use std::os::unix::fs::PermissionsExt;
            assert!(path.metadata().unwrap().permissions().mode() & 0o111 != 0);
        }
        // A second ensure is idempotent (same path, same content).
        assert_eq!(ensure_noop_browser(root.path()), Some(path));
    }

    #[test]
    fn urlencode_matches_encode_uri_component() {
        assert_eq!(
            urlencode("org:create_api_key user:profile"),
            "org%3Acreate_api_key%20user%3Aprofile"
        );
        assert_eq!(urlencode("https://a/b"), "https%3A%2F%2Fa%2Fb");
    }

    #[test]
    fn compose_claude_credentials_live_mcp_wins_over_stale_slot() {
        let target = serde_json::json!({
            "claudeAiOauth": { "accessToken": "alice" },
            "trustedDeviceToken": "alice-device",
            "mcpOAuth": { "github": { "accessToken": "stale" } },
            "pluginSecrets": { "old": true },
        });
        let live = serde_json::json!({
            "claudeAiOauth": { "accessToken": "bob" },
            "trustedDeviceToken": "bob-device",
            "mcpOAuth": { "github": { "accessToken": "live" } },
            "pluginSecrets": { "live": true },
        });
        let composed = compose_claude_credentials(&target, Some(&live));
        assert_eq!(composed["claudeAiOauth"]["accessToken"], "alice");
        assert_eq!(composed["trustedDeviceToken"], "alice-device");
        assert_eq!(composed["mcpOAuth"]["github"]["accessToken"], "live");
        assert_eq!(composed["pluginSecrets"]["live"], true);
        assert!(composed["pluginSecrets"].get("old").is_none());
    }

    #[test]
    fn compose_claude_credentials_does_not_resurrect_absent_live_mcp() {
        let target = serde_json::json!({
            "claudeAiOauth": { "accessToken": "alice" },
            "mcpOAuth": { "github": { "accessToken": "stale" } },
        });
        let live = serde_json::json!({
            "claudeAiOauth": { "accessToken": "bob" },
        });
        let composed = compose_claude_credentials(&target, Some(&live));
        assert_eq!(composed["claudeAiOauth"]["accessToken"], "alice");
        assert!(composed.get("mcpOAuth").is_none());
    }

    #[test]
    fn compose_claude_credentials_passthrough_without_live_or_oauth() {
        let target = serde_json::json!({
            "claudeAiOauth": { "accessToken": "alice" },
            "mcpOAuth": { "github": { "accessToken": "slot" } },
        });
        assert_eq!(compose_claude_credentials(&target, None), target);

        let api_key = serde_json::json!({ "apiKey": "sk-x" });
        let live = serde_json::json!({
            "claudeAiOauth": { "accessToken": "bob" },
            "mcpOAuth": { "github": { "accessToken": "live" } },
        });
        assert_eq!(
            compose_claude_credentials(&api_key, Some(&live)),
            api_key,
            "opaque/API-key shapes activate verbatim"
        );
    }

    #[test]
    fn with_claude_ai_oauth_keeps_sibling_keys() {
        let creds = serde_json::json!({
            "claudeAiOauth": { "accessToken": "old" },
            "mcpOAuth": { "github": { "accessToken": "keep" } },
        });
        let updated = with_claude_ai_oauth(&creds, serde_json::json!({ "accessToken": "new" }));
        assert_eq!(updated["claudeAiOauth"]["accessToken"], "new");
        assert_eq!(updated["mcpOAuth"]["github"]["accessToken"], "keep");
    }
}

#[cfg(test)]
mod probe_tests {
    use super::*;

    fn snapshot() -> UsageSnapshot {
        UsageSnapshot {
            windows: vec![AgentUsageWindow {
                label: "5h".into(),
                used_fraction: 0.4,
                resets_at: None,
            }],
            plan_label: None,
            codex_reset_credits: None,
        }
    }

    #[test]
    fn remote_login_tunnels_only_forward_the_redirect_port() {
        let url = "https://auth.openai.com/oauth/authorize?client_id=x\
                   &redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback";
        assert!(tunnel_port_allowed(1455, Some(url)));
        // A port the authorize url doesn't redirect to, a privileged port,
        // or no url at all: refused.
        assert!(!tunnel_port_allowed(22, Some(url)));
        assert!(!tunnel_port_allowed(8080, Some(url)));
        assert!(!tunnel_port_allowed(1455, None));
        let privileged = "https://x/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A80%2Fcb";
        assert!(!tunnel_port_allowed(80, Some(privileged)));
    }

    #[tokio::test]
    async fn a_pasted_code_with_another_logins_state_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(AgentAccountsConfig {
            data_dir: dir.path().to_path_buf(),
            claude_config_dir: dir.path().join("claude"),
            claude_config_file: dir.path().join("claude.json"),
            codex_home: dir.path().join("codex"),
            cursor_sdk_auth_file: dir.path().join("cursor.json"),
            claude_keychain_service: None,
            antigravity_home: None,
            antigravity_keychain: false,
            ..AgentAccountsConfig::isolated(dir.path())
        });
        let start = accounts.start_claude_paste_login();
        assert!(start.url.contains("state="));
        // The verifier never rides the authorize url.
        let verifier = match lock(&accounts.inner.flows).get(&start.login_id) {
            Some(LoginFlow::Claude {
                verifier, state, ..
            }) => {
                assert_ne!(verifier, state);
                verifier.clone()
            }
            _ => panic!("paste flow registered"),
        };
        assert!(!start.url.contains(&verifier));
        let error = accounts
            .complete_login(&start.login_id, "code#not-the-state")
            .await
            .unwrap_err();
        assert!(error.to_string().contains("different sign-in"), "{error}");
    }

    #[test]
    fn only_401_and_403_count_as_a_rejected_token() {
        assert!(matches!(
            classify_status(401, None),
            ProbeError::Unauthorized { .. }
        ));
        assert!(matches!(
            classify_status(403, None),
            ProbeError::Unauthorized { .. }
        ));
        assert!(matches!(
            classify_status(429, Some(90)),
            ProbeError::RateLimited {
                retry_after_secs: Some(90)
            }
        ));
        assert!(matches!(
            classify_status(503, None),
            ProbeError::Http { status: 503, .. }
        ));
    }

    #[test]
    fn rate_limit_backoff_honours_retry_after_within_bounds() {
        let limited = |secs| ProbeError::RateLimited {
            retry_after_secs: secs,
        };
        assert_eq!(limited(Some(120)).backoff(), Duration::from_secs(120));
        // Clamped: a 0 must not turn into hammering, a day must not stall usage.
        assert_eq!(limited(Some(0)).backoff(), Duration::from_secs(30));
        assert_eq!(limited(Some(86_400)).backoff(), Duration::from_secs(3600));
        assert_eq!(limited(None).backoff(), Duration::from_secs(300));
    }

    #[test]
    fn retry_after_parses_seconds_and_http_dates() {
        let now = Utc::now();
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(reqwest::header::RETRY_AFTER, "45".parse().unwrap());
        assert_eq!(retry_after_secs(&headers, now), Some(45));
        let at = (now + chrono::TimeDelta::seconds(120)).to_rfc2822();
        headers.insert(reqwest::header::RETRY_AFTER, at.parse().unwrap());
        let parsed = retry_after_secs(&headers, now).unwrap();
        assert!((119..=120).contains(&parsed));
    }

    #[test]
    fn a_failure_keeps_the_last_good_usage_and_backs_off() {
        let mut entry = UsageEntry::default();
        entry.record(Ok(snapshot()), "creds".into(), 1_000);
        assert!(entry.error.is_none());
        let later = 1_000 + FORCED_MIN_INTERVAL.as_millis() as i64 + 1;
        entry.record(
            Err(ProbeError::RateLimited {
                retry_after_secs: Some(120),
            }),
            "creds".into(),
            later,
        );
        // The meters that were right a minute ago survive the 429.
        assert_eq!(entry.usage, Some(snapshot()));
        assert_eq!(entry.fetched_at, Some(1_000));
        // Inside the Retry-After window nothing re-probes — not even with
        // fresh credentials, since a rate limit isn't about the token.
        let inside = later + 60_000;
        assert!(!entry.probe_due("creds", inside));
        assert!(!entry.probe_due("new-creds", inside));
        assert!(entry.probe_due("creds", later + 121_000));
    }

    #[test]
    fn a_rejected_token_reprobes_once_the_credentials_change() {
        let mut entry = UsageEntry::default();
        entry.record(
            Err(ProbeError::Unauthorized { status: 401 }),
            "old".into(),
            1_000,
        );
        let soon = 1_000 + FORCED_MIN_INTERVAL.as_millis() as i64 + 1;
        assert!(!entry.probe_due("old", soon));
        assert!(entry.probe_due("refreshed", soon));
    }

    #[test]
    fn usage_errors_read_as_reasons() {
        let mut entry = UsageEntry::default();
        entry.record(
            Err(ProbeError::RateLimited {
                retry_after_secs: Some(120),
            }),
            "c".into(),
            0,
        );
        let message = |harness, active, error: &ProbeError| {
            usage_error_message(harness, None, active, error, &entry, 0)
        };
        assert_eq!(
            message(
                HarnessId::ClaudeCode,
                true,
                &ProbeError::RateLimited {
                    retry_after_secs: Some(120)
                }
            )
            .as_deref(),
            Some("Rate limited by Anthropic — retrying in 2m")
        );
        assert_eq!(
            message(
                HarnessId::ClaudeCode,
                false,
                &ProbeError::Unauthorized { status: 401 }
            )
            .as_deref(),
            Some("Signed out — sign in again")
        );
        assert_eq!(
            message(
                HarnessId::Codex,
                false,
                &ProbeError::NoCredentials {
                    why: NoCredentials::Missing
                }
            ),
            None
        );
    }

    #[test]
    fn the_usage_cache_file_round_trips() {
        let mut entry = UsageEntry::default();
        entry.record(Ok(snapshot()), "c".into(), 5);
        let file = UsageCacheFile {
            entries: HashMap::from([("claude-code:acct".to_string(), entry)]),
        };
        let json = serde_json::to_string(&file).unwrap();
        let back: UsageCacheFile = serde_json::from_str(&json).unwrap();
        let entry = &back.entries["claude-code:acct"];
        assert_eq!(entry.usage, Some(snapshot()));
        assert_eq!(entry.fetched_at, Some(5));
        // The fingerprint is a digest, never the credential blob.
        assert!(!json.contains("accessToken"));
    }
}

#[cfg(test)]
mod login_tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// Temp homes for every provider; never the real logins or Keychain.
    fn config(root: &Path) -> AgentAccountsConfig {
        AgentAccountsConfig {
            data_dir: root.join("data"),
            claude_config_dir: root.join("claude"),
            claude_config_file: root.join("claude.json"),
            codex_home: root.join("codex"),
            cursor_sdk_auth_file: root.join("cursor-sdk").join("auth.json"),
            claude_keychain_service: None,
            antigravity_home: Some(root.join("gemini")),
            antigravity_keychain: false,
            ..AgentAccountsConfig::isolated(root)
        }
    }

    fn write(path: &Path, contents: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }

    #[test]
    fn loopback_port_reads_only_local_http_redirects() {
        assert_eq!(
            loopback_port(
                "https://auth.openai.com/oauth/authorize?client_id=x\
                 &redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback"
            ),
            Some(1455)
        );
        assert_eq!(
            loopback_port(
                "https://accounts.google.com/o/oauth2/auth?redirect_uri=http://127.0.0.1:51234/"
            ),
            Some(51234)
        );
        // Anthropic's manual page, a remote host, no redirect at all.
        assert_eq!(
            loopback_port(
                "https://claude.ai/oauth/authorize?redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Foauth%2Fcode%2Fcallback"
            ),
            None
        );
        assert_eq!(
            loopback_port("https://x.test/?redirect_uri=http://example.com:80/cb"),
            None
        );
        assert_eq!(loopback_port("https://cursor.com/loginDeepControl"), None);
        assert_eq!(loopback_port(""), None);
    }

    #[test]
    fn the_paste_code_fallback_keeps_anthropics_manual_redirect() {
        let tmp = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(config(tmp.path()));
        let start = accounts.start_claude_paste_login();
        assert_eq!(start.mode, AgentLoginMode::PasteCode);
        assert_eq!(start.callback_port, None);
        assert!(
            start
                .url
                .contains("redirect_uri=https%3A%2F%2Fconsole.anthropic.com")
        );
    }

    #[tokio::test]
    async fn antigravity_login_is_detected_from_settings_and_token_presence() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("gemini");
        let acp = home.join("antigravity-acp");
        // Never signed in.
        assert_eq!(detect_antigravity_login(&home, false).await, None);
        // A first sign-in: the consumer token, no saved method yet.
        write(&acp.join("acp_token.json"), "{}");
        let login = detect_antigravity_login(&home, false).await.unwrap();
        assert_eq!(login.method, "oauth-personal");
        let row = login.account();
        assert_eq!(row.harness, HarnessId::Antigravity);
        assert_eq!(row.display_name.as_deref(), Some("Google account"));
        assert_eq!(row.email, None);
        assert!(row.active && !row.switchable);
        assert!(row.usage_windows.is_empty() && row.usage_error.is_none());
        // Gemini Enterprise keeps its own token file.
        write(
            &acp.join("settings.json"),
            r#"{"auth": {"type": "oauth-business"}}"#,
        );
        assert_eq!(detect_antigravity_login(&home, false).await, None);
        write(&acp.join("acp_business_token.json"), "{}");
        let business = detect_antigravity_login(&home, false).await.unwrap();
        assert_eq!(
            business.account().plan_label.as_deref(),
            Some("Gemini Enterprise")
        );
        // Key-based methods: the saved method is the login.
        write(
            &acp.join("settings.json"),
            r#"{"auth": {"type": "gemini-api-key"}}"#,
        );
        let key = detect_antigravity_login(&home, false).await.unwrap();
        assert_eq!(
            key.account().display_name.as_deref(),
            Some("Gemini API key")
        );
        assert_eq!(key.account().auth_kind, Some(AgentAuthKind::ApiKey));
        // Signed out: the method stays, the Google token is gone.
        write(
            &acp.join("settings.json"),
            r#"{"auth": {"type": "oauth-personal"}}"#,
        );
        std::fs::remove_file(acp.join("acp_token.json")).unwrap();
        assert_eq!(detect_antigravity_login(&home, false).await, None);
    }

    #[tokio::test]
    async fn the_list_shows_the_live_antigravity_login_as_one_active_row() {
        let tmp = tempfile::tempdir().unwrap();
        let config = config(tmp.path());
        let accounts = AgentAccounts::new(config.clone());
        let listed = |snapshot: &AgentAccountsSnapshot| {
            snapshot
                .accounts
                .iter()
                .filter(|a| a.harness == HarnessId::Antigravity)
                .cloned()
                .collect::<Vec<_>>()
        };
        assert!(listed(&accounts.list(false).await.unwrap()).is_empty());
        write(
            &config
                .antigravity_home
                .as_ref()
                .unwrap()
                .join("antigravity-acp/acp_token.json"),
            "{}",
        );
        let rows = listed(&accounts.list(true).await.unwrap());
        assert_eq!(rows.len(), 1);
        assert!(rows[0].active && !rows[0].switchable);
        // The live login can't be forgotten out from under the agent.
        assert!(
            accounts
                .forget(HarnessId::Antigravity, &rows[0].id)
                .await
                .is_err()
        );
    }

    /// A stand-in for Anthropic's token endpoint: accepts one code and
    /// replies with a token set naming the account.
    pub(super) async fn token_server() -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let url = format!("http://{}/token", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut request = vec![0u8; 16 * 1024];
                let n = socket.read(&mut request).await.unwrap_or(0);
                let request = String::from_utf8_lossy(&request[..n]).to_string();
                let leaky = request.contains("\"code\":\"leaky-code\"");
                let body = if request.contains("\"code\":\"good-code\"")
                    && request.contains("\"redirect_uri\":\"http://localhost:")
                {
                    serde_json::json!({
                        "access_token": "access",
                        "refresh_token": "refresh",
                        "expires_in": 3600,
                        "account": { "email_address": "new@example.com", "uuid": "acct-new" },
                    })
                    .to_string()
                } else if leaky {
                    // An odd error that echoes token material.
                    r#"{"error":"invalid_grant","access_token":"LEAKED-SECRET-123"}"#.into()
                } else {
                    String::new()
                };
                let status = if body.is_empty() || leaky {
                    "400 Bad Request"
                } else {
                    "200 OK"
                };
                let _ = socket
                    .write_all(
                        http_response(status, &[("Content-Type", "application/json")], &body)
                            .as_bytes(),
                    )
                    .await;
            }
        });
        (url, task)
    }

    async fn browser_get(port: u16, target: &str) -> String {
        let mut socket = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        socket
            .write_all(
                format!("GET {target} HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n").as_bytes(),
            )
            .await
            .unwrap();
        let mut response = String::new();
        let _ = socket.read_to_string(&mut response).await;
        response
    }

    async fn poll_until_settled(accounts: &AgentAccounts, login_id: &str) -> AgentLoginPoll {
        for _ in 0..100 {
            let poll = accounts.poll_login(login_id).await.unwrap();
            if poll.status != AgentLoginStatus::Pending {
                return poll;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("login never settled");
    }

    #[tokio::test]
    async fn claude_loopback_login_finishes_when_the_browser_lands() {
        let tmp = tempfile::tempdir().unwrap();
        let (token_url, _server) = token_server().await;
        let endpoints = ProbeEndpoints {
            claude_loopback_token: token_url,
            claude_profile: "http://127.0.0.1:9/profile".into(),
            ..Default::default()
        };
        let accounts =
            AgentAccounts::with_endpoints(config(tmp.path()), endpoints, Default::default());
        let start = accounts.start_login(HarnessId::ClaudeCode).await.unwrap();
        assert_eq!(start.mode, AgentLoginMode::Browser);
        let port = start.callback_port.unwrap();
        let state = reqwest::Url::parse(&start.url)
            .unwrap()
            .query_pairs()
            .find(|(k, _)| k == "state")
            .unwrap()
            .1
            .into_owned();

        // Strays neither finish nor kill the login.
        assert!(
            browser_get(port, "/favicon.ico")
                .await
                .starts_with("HTTP/1.1 404")
        );
        assert!(
            browser_get(port, "/callback?code=good-code&state=someone-else")
                .await
                .starts_with("HTTP/1.1 400")
        );
        let poll = accounts.poll_login(&start.login_id).await.unwrap();
        assert_eq!(poll.status, AgentLoginStatus::Pending);

        // The real redirect: redeemed, saved, and the browser sent on to the
        // CLI's success page.
        let response = browser_get(port, &format!("/callback?code=good-code&state={state}")).await;
        assert!(response.starts_with("HTTP/1.1 302"), "{response}");
        assert!(response.contains(CLAUDE_LOOPBACK_SUCCESS_URL));
        let poll = poll_until_settled(&accounts, &start.login_id).await;
        assert_eq!(poll.status, AgentLoginStatus::Done, "{:?}", poll.message);
        // No live login to strand: the new account goes live at once.
        let snapshot = accounts.list(false).await.unwrap();
        assert!(
            snapshot
                .accounts
                .iter()
                .any(|a| a.harness == HarnessId::ClaudeCode
                    && a.email.as_deref() == Some("new@example.com")
                    && a.active)
        );
    }

    fn write_live_claude(root: &Path, uuid: &str, email: &str, token: &str) {
        let config = config(root);
        write(
            &config.claude_config_file,
            &serde_json::json!({
                "oauthAccount": { "accountUuid": uuid, "emailAddress": email },
                "projects": { "/keep/me": {} },
            })
            .to_string(),
        );
        write(
            &config.claude_creds_file(),
            &serde_json::json!({
                "claudeAiOauth": { "accessToken": token, "refreshToken": format!("rt-{token}"), "expiresAt": 1 },
                "mcpOAuth": { "server": "keep" },
            })
            .to_string(),
        );
    }

    pub(super) async fn sign_in_new_account(accounts: &AgentAccounts) {
        let start = accounts.start_login(HarnessId::ClaudeCode).await.unwrap();
        let port = start.callback_port.unwrap();
        let state = reqwest::Url::parse(&start.url)
            .unwrap()
            .query_pairs()
            .find(|(k, _)| k == "state")
            .unwrap()
            .1
            .into_owned();
        browser_get(port, &format!("/callback?code=good-code&state={state}")).await;
        let poll = poll_until_settled(accounts, &start.login_id).await;
        assert_eq!(poll.status, AgentLoginStatus::Done, "{:?}", poll.message);
    }

    fn loopback_accounts(root: &Path, token_url: String) -> AgentAccounts {
        loopback_accounts_of(config(root), token_url)
    }

    pub(super) fn loopback_accounts_of(
        config: AgentAccountsConfig,
        token_url: String,
    ) -> AgentAccounts {
        let endpoints = ProbeEndpoints {
            claude_loopback_token: token_url,
            claude_profile: "http://127.0.0.1:9/profile".into(),
            ..Default::default()
        };
        AgentAccounts::with_endpoints(config, endpoints, Default::default())
    }

    /// Answers every request with `status`/`body`, counting them.
    async fn fixed_server(
        status: &'static str,
        body: &'static str,
    ) -> (String, Arc<std::sync::atomic::AtomicUsize>) {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = hits.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut request = vec![0u8; 16 * 1024];
                let _ = socket.read(&mut request).await;
                // (A preview scan elsewhere in the test process probes every
                // local listener with `HEAD /`: not counted.)
                if !request.starts_with(b"HEAD ") {
                    counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                }
                let _ = socket
                    .write_all(
                        http_response(status, &[("Content-Type", "application/json")], body)
                            .as_bytes(),
                    )
                    .await;
            }
        });
        (url, hits)
    }

    pub(super) fn claude_slot(uuid: &str, email: &str, refresh: &str, expires_at: i64) -> Slot {
        Slot {
            id: slot_id_for(HarnessId::ClaudeCode, uuid),
            harness: HarnessId::ClaudeCode,
            account_key: uuid.into(),
            profile: SlotProfile {
                email: email.into(),
                display_name: None,
                organization: None,
                plan: None,
                auth_kind: AgentAuthKind::Oauth,
            },
            credentials: serde_json::json!({ "claudeAiOauth": {
                "accessToken": format!("at-{refresh}"),
                "refreshToken": refresh,
                "expiresAt": expires_at,
            }}),
            claude_config: Some(serde_json::json!({
                "oauthAccount": { "accountUuid": uuid, "emailAddress": email },
            })),
            saved_at: now_ms(),
            created_at: None,
            store_key: None,
        }
    }

    #[test]
    fn an_older_claude_rotation_is_recognised() {
        let pair = |refresh: &str, expires: serde_json::Value| serde_json::json!({ "claudeAiOauth": { "refreshToken": refresh, "expiresAt": expires } });
        assert!(claude_login_is_older(
            &pair("old", 10.into()),
            &pair("new", 20.into())
        ));
        // The same pair, a newer one, or unknown expiries never count.
        assert!(!claude_login_is_older(
            &pair("new", 10.into()),
            &pair("new", 20.into())
        ));
        assert!(!claude_login_is_older(
            &pair("newer", 30.into()),
            &pair("new", 20.into())
        ));
        assert!(!claude_login_is_older(
            &pair("old", 0.into()),
            &pair("new", 20.into())
        ));
        assert!(!claude_login_is_older(
            &pair("old", serde_json::Value::Null),
            &pair("new", 20.into())
        ));
        assert!(!claude_login_is_older(
            &serde_json::json!({}),
            &pair("new", 20.into())
        ));
    }

    #[tokio::test]
    async fn a_stale_live_read_never_replaces_a_newer_claude_slot() {
        let tmp = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(config(tmp.path()));
        write_live_claude(tmp.path(), "acct-a", "a@example.com", "stale");
        let newer = claude_slot("acct-a", "a@example.com", "rotated", now_ms() + 3_600_000);
        accounts.write_slot(&newer).unwrap();

        accounts.list(false).await.unwrap();
        let slot = accounts
            .read_slot(HarnessId::ClaudeCode, &newer.id)
            .unwrap();
        assert_eq!(slot.credentials["claudeAiOauth"]["refreshToken"], "rotated");
    }

    /// A login that another account's slot has isn't saved for the one the
    /// identity names, whose row stays, though it expires later than that
    /// one's or that one has no slot.
    #[tokio::test]
    async fn a_login_another_claude_slot_has_is_not_saved_again() {
        for saved in [true, false] {
            let tmp = tempfile::tempdir().unwrap();
            let config = config(tmp.path());
            let accounts = AgentAccounts::new(config.clone());
            write_live_claude(tmp.path(), "acct-b", "b@example.com", "live");
            let other = claude_slot("acct-a", "a@example.com", "rt-a", now_ms() + 7_200_000);
            let own = claude_slot("acct-b", "b@example.com", "rt-b", now_ms() + 3_600_000);
            accounts.write_slot(&other).unwrap();
            if saved {
                accounts.write_slot(&own).unwrap();
            }
            write(&config.claude_creds_file(), &other.credentials.to_string());
            let listed = accounts.list(false).await.unwrap();
            let held = |slot: &Slot| {
                let slot = accounts.read_slot(HarnessId::ClaudeCode, &slot.id);
                slot.map(|slot| slot.credentials)
            };
            assert_eq!(held(&own), saved.then(|| own.credentials.clone()));
            assert_eq!(held(&other), Some(other.credentials.clone()));
            let row = |slot: &Slot| {
                let row = listed.accounts.iter().find(|row| row.id == slot.id);
                row.map(|row| (row.active, row.switchable))
            };
            assert_eq!(row(&own), Some((true, saved)));
            assert_eq!(row(&other), Some((false, true)));
        }
    }

    /// `acct-b` live by the identity file, with the login of `acct-a`'s slot in
    /// the credentials file, and a slot of its own if `saved`: the two slots,
    /// that of `acct-a` first.
    fn write_mixed_claude(root: &Path, saved: bool) -> [Slot; 2] {
        let accounts = AgentAccounts::new(config(root));
        write_live_claude(root, "acct-b", "b@example.com", "live");
        let other = claude_slot("acct-a", "a@example.com", "rt-a", now_ms() + 7_200_000);
        let own = claude_slot("acct-b", "b@example.com", "rt-b", now_ms() + 3_600_000);
        accounts.write_slot(&other).unwrap();
        if saved {
            accounts.write_slot(&own).unwrap();
        }
        let live = other.credentials.to_string();
        write(&config(root).claude_creds_file(), &live);
        [other, own]
    }

    fn saved_claude(accounts: &AgentAccounts, slot: &Slot) -> Option<serde_json::Value> {
        let slot = accounts.read_slot(HarnessId::ClaudeCode, &slot.id);
        slot.map(|slot| slot.credentials)
    }

    /// A login that was another slot's isn't saved for the account the identity
    /// names once that slot is removed, nor by an engine started since. What is
    /// kept to know it by is for its user alone, and isn't the token.
    #[tokio::test]
    async fn a_login_of_a_removed_claude_slot_is_not_saved() {
        for saved in [true, false] {
            for restarted in [true, false] {
                let case = format!("saved: {saved}, restarted: {restarted}");
                let tmp = tempfile::tempdir().unwrap();
                let [other, own] = write_mixed_claude(tmp.path(), saved);
                let mut accounts = AgentAccounts::new(config(tmp.path()));
                let removed = accounts.forget(HarnessId::ClaudeCode, &other.id).await;
                let mut listed = removed.expect(&case);
                if restarted {
                    accounts = AgentAccounts::new(config(tmp.path()));
                    listed = accounts.list(false).await.unwrap();
                }

                let kept = saved.then(|| own.credentials.clone());
                assert_eq!(saved_claude(&accounts, &own), kept, "{case}");
                assert_eq!(saved_claude(&accounts, &other), None, "{case}");
                let rows: Vec<_> = listed
                    .accounts
                    .iter()
                    .filter(|row| row.harness == HarnessId::ClaudeCode)
                    .collect();
                assert_eq!(rows.len(), 1, "{case}");
                assert_eq!(rows[0].id, own.id, "{case}");
                assert!(rows[0].active, "{case}");
                assert_eq!(rows[0].switchable, saved, "{case}");
                assert_eq!(rows[0].saved_at.is_some(), saved, "{case}");

                let file = config(tmp.path()).skipped_claude_file();
                let raw = std::fs::read_to_string(&file).unwrap();
                assert!(!raw.contains("rt-a"), "{raw}");
                let skipped = Some(SkippedClaudeLogin::new(&own.id, "rt-a"));
                assert_eq!(serde_json::from_str(&raw).ok(), skipped, "{case}");
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = std::fs::metadata(&file).unwrap().permissions().mode();
                    assert_eq!(mode & 0o777, 0o600);
                }
            }
        }
    }

    /// Nor once the other slot is signed in to again, though nothing was listed
    /// since its login became the live one, or it is done twice.
    #[tokio::test]
    async fn a_login_of_before_a_claude_slot_was_signed_in_to_again_is_not_saved() {
        for listed in [true, false] {
            for saved in [true, false] {
                let case = format!("listed: {listed}, saved: {saved}");
                let tmp = tempfile::tempdir().unwrap();
                let [_, own] = write_mixed_claude(tmp.path(), saved);
                let (token_url, _server) = token_server().await;
                let accounts = loopback_accounts(tmp.path(), token_url);
                let other = claude_slot("acct-new", "new@example.com", "rt-a", i64::MAX);
                accounts.write_slot(&other).unwrap();
                let a = slot_id_for(HarnessId::ClaudeCode, "acct-a");
                let a = accounts
                    .slots_dir(HarnessId::ClaudeCode)
                    .unwrap()
                    .join(format!("{a}.json"));
                std::fs::remove_file(a).unwrap();
                if listed {
                    accounts.list(false).await.unwrap();
                }

                let kept = saved.then(|| own.credentials.clone());
                for _ in 0..2 {
                    sign_in_new_account(&accounts).await;
                }
                for _ in 0..2 {
                    accounts.list(false).await.unwrap();
                    assert_eq!(saved_claude(&accounts, &own), kept, "{case}");
                }
                let again = saved_claude(&accounts, &other).unwrap();
                assert_eq!(again["claudeAiOauth"]["refreshToken"], "refresh", "{case}");
            }
        }
    }

    /// A login that a new sign-in replaced says nothing of another account's
    /// that is live with its own.
    #[tokio::test]
    async fn a_claude_sign_in_does_not_keep_the_live_login_from_being_saved() {
        let tmp = tempfile::tempdir().unwrap();
        let (token_url, _server) = token_server().await;
        let accounts = loopback_accounts(tmp.path(), token_url);
        write_live_claude(tmp.path(), "acct-b", "b@example.com", "live");
        let other = claude_slot("acct-new", "new@example.com", "rt-a", 0);
        accounts.write_slot(&other).unwrap();
        sign_in_new_account(&accounts).await;
        assert!(lock(&accounts.inner.skipped_claude).is_some());

        accounts.list(false).await.unwrap();
        let own = claude_slot("acct-b", "b@example.com", "", 0);
        let own = saved_claude(&accounts, &own).unwrap();
        assert_eq!(own["claudeAiOauth"]["refreshToken"], "rt-live");
        assert_eq!(*lock(&accounts.inner.skipped_claude), None);
    }

    /// The login a new sign-in replaces is remembered before its slot is written
    /// over, so that one cut short between the two loses nothing.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_replaced_claude_login_is_remembered_before_its_slot_is_written() {
        use std::os::unix::ffi::OsStrExt;
        let tmp = tempfile::tempdir().unwrap();
        let (token_url, _server) = token_server().await;
        let accounts = loopback_accounts(tmp.path(), token_url);
        write_live_claude(tmp.path(), "acct-b", "b@example.com", "live");
        let other = claude_slot("acct-new", "new@example.com", "rt-a", 0);
        let slot = accounts
            .slots_dir(HarnessId::ClaudeCode)
            .unwrap()
            .join(format!("{}.json", other.id));
        let name = std::ffi::CString::new(slot.as_os_str().as_bytes()).unwrap();
        // SAFETY: a valid NUL-terminated path in an isolated temporary directory.
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        // The slot is read once for its login, and again as it is written over:
        // that waits here until what it had is remembered, or never will be.
        let skipped = config(tmp.path()).skipped_claude_file();
        let raw = serde_json::to_string(&other).unwrap();
        let reads = std::thread::spawn(move || {
            std::fs::write(&slot, &raw).unwrap();
            let since = Instant::now();
            while !skipped.exists() && since.elapsed() < Duration::from_secs(10) {
                std::thread::sleep(Duration::from_millis(5));
            }
            let remembered = std::fs::read_to_string(&skipped).ok();
            std::fs::write(&slot, &raw).unwrap();
            remembered
        });
        sign_in_new_account(&accounts).await;

        let remembered = reads.join().unwrap().expect("not remembered before");
        let own = slot_id_for(HarnessId::ClaudeCode, "acct-b");
        assert_eq!(
            serde_json::from_str::<SkippedClaudeLogin>(&remembered).unwrap(),
            SkippedClaudeLogin::new(&own, "rt-a")
        );
        let again = saved_claude(&accounts, &other).unwrap();
        assert_eq!(again["claudeAiOauth"]["refreshToken"], "refresh");
    }

    /// An account with a slot by its email address and one by its id, of which
    /// either is the live one, still has its login saved once the other is
    /// signed in to again, and once that is removed.
    #[tokio::test]
    async fn a_claude_login_is_not_skipped_for_the_same_accounts_other_slot() {
        const EMAIL: &str = "new@example.com";
        const TOKENS: &str = r#"{"access_token":"access","refresh_token":"refresh","account":{"email_address":"new@example.com"}}"#;
        for live_by_id in [true, false] {
            for signed_in in [true, false] {
                let case = format!("live by id: {live_by_id}, signed in: {signed_in}");
                let tmp = tempfile::tempdir().unwrap();
                // What names no id gets the slot its address for a key.
                let (token_url, _server) = token_server().await;
                let (unnamed_url, _) = fixed_server("200 OK", TOKENS).await;
                let token_url = if live_by_id { unnamed_url } else { token_url };
                let accounts = loopback_accounts(tmp.path(), token_url);
                write_live_claude(tmp.path(), "acct-new", EMAIL, "live");
                let by_id = claude_slot("acct-new", EMAIL, "rt-live", 1);
                let by_email = claude_slot(EMAIL, EMAIL, "rt-live", 1);
                let (own, other) = if live_by_id {
                    (by_id, by_email)
                } else {
                    let identity = serde_json::json!({ "oauthAccount": { "emailAddress": EMAIL } });
                    let file = config(tmp.path()).claude_config_file;
                    write(&file, &identity.to_string());
                    (by_email, by_id)
                };
                accounts.write_slot(&other).unwrap();
                let remembered = || lock(&accounts.inner.skipped_claude).clone();
                let own_login = || {
                    let login = saved_claude(&accounts, &own)?;
                    str_field(&login["claudeAiOauth"], "refreshToken")
                };

                if signed_in {
                    sign_in_new_account(&accounts).await;
                    assert_eq!(remembered(), None, "{case}");
                    let again = saved_claude(&accounts, &other).unwrap();
                    assert_eq!(again["claudeAiOauth"]["refreshToken"], "refresh", "{case}");
                } else {
                    accounts.list(false).await.unwrap();
                    assert_eq!(remembered(), None, "{case}");
                    assert_eq!(own_login(), None, "{case}");
                }
                let removed = accounts.forget(HarnessId::ClaudeCode, &other.id).await;
                removed.expect(&case);
                assert_eq!(saved_claude(&accounts, &other), None, "{case}");
                assert_eq!(own_login().as_deref(), Some("rt-live"), "{case}");
                assert_eq!(remembered(), None, "{case}");
            }
        }
    }

    /// Two ids are two accounts, though they share an email address: the login
    /// of one isn't saved for the other, signed in to again or removed.
    #[tokio::test]
    async fn claude_accounts_that_share_an_address_are_told_apart() {
        for signed_in in [true, false] {
            let tmp = tempfile::tempdir().unwrap();
            let (token_url, _server) = token_server().await;
            let accounts = loopback_accounts(tmp.path(), token_url);
            write_live_claude(tmp.path(), "acct-b", "new@example.com", "live");
            let own = claude_slot("acct-b", "new@example.com", "", 0);
            let other = claude_slot("acct-new", "new@example.com", "rt-a", i64::MAX);
            accounts.write_slot(&other).unwrap();
            let live = other.credentials.to_string();
            write(&config(tmp.path()).claude_creds_file(), &live);
            if signed_in {
                sign_in_new_account(&accounts).await;
            } else {
                let removed = accounts.forget(HarnessId::ClaudeCode, &other.id).await;
                removed.unwrap();
            }
            for _ in 0..2 {
                let skipped = Some(SkippedClaudeLogin::new(&own.id, "rt-a"));
                assert_eq!(*lock(&accounts.inner.skipped_claude), skipped);
                accounts.list(false).await.unwrap();
                assert_eq!(saved_claude(&accounts, &own), None);
            }
        }
    }

    /// Whose login is live is read anew as a slot is removed, though a list just
    /// before saw another; and one that is live with its own has nothing
    /// remembered for it after.
    #[tokio::test]
    async fn a_claude_slot_is_removed_by_the_login_that_is_live_then() {
        for replaced in [true, false] {
            let tmp = tempfile::tempdir().unwrap();
            let config = config(tmp.path());
            let accounts = AgentAccounts::new(config.clone());
            write_live_claude(tmp.path(), "acct-b", "b@example.com", "live");
            let own = claude_slot("acct-b", "b@example.com", "", 0);
            let other = claude_slot("acct-a", "a@example.com", "rt-a", i64::MAX);
            accounts.write_slot(&other).unwrap();
            accounts.list(false).await.unwrap();
            if replaced {
                write(&config.claude_creds_file(), &other.credentials.to_string());
            }
            let removed = accounts.forget(HarnessId::ClaudeCode, &other.id).await;
            removed.unwrap();

            let skipped = replaced.then(|| SkippedClaudeLogin::new(&own.id, "rt-a"));
            assert_eq!(*lock(&accounts.inner.skipped_claude), skipped);
            assert_eq!(config.skipped_claude_file().exists(), replaced);
            *lock(&accounts.inner.claude_credentials) = None;
            accounts.list(false).await.unwrap();
            assert_eq!(saved_claude(&accounts, &other), None);
            let kept = saved_claude(&accounts, &own).unwrap();
            assert_eq!(kept["claudeAiOauth"]["refreshToken"], "rt-live");
        }
    }

    /// So it is as one is signed in to again.
    #[tokio::test]
    async fn a_claude_slot_is_signed_in_to_by_the_login_that_is_live_then() {
        let tmp = tempfile::tempdir().unwrap();
        let (token_url, _server) = token_server().await;
        let accounts = loopback_accounts(tmp.path(), token_url);
        write_live_claude(tmp.path(), "acct-b", "b@example.com", "live");
        let own = claude_slot("acct-b", "b@example.com", "", 0);
        let other = claude_slot("acct-new", "new@example.com", "rt-a", i64::MAX);
        accounts.write_slot(&other).unwrap();
        accounts.list(false).await.unwrap();
        let live = other.credentials.to_string();
        write(&config(tmp.path()).claude_creds_file(), &live);
        sign_in_new_account(&accounts).await;

        let skipped = Some(SkippedClaudeLogin::new(&own.id, "rt-a"));
        for _ in 0..2 {
            accounts.list(false).await.unwrap();
            assert_eq!(*lock(&accounts.inner.skipped_claude), skipped);
            let kept = saved_claude(&accounts, &own).unwrap();
            assert_eq!(kept["claudeAiOauth"]["refreshToken"], "rt-live");
            *lock(&accounts.inner.claude_credentials) = None;
        }
    }

    /// What was skipped for one account isn't added to for another. Of several
    /// for one, any that the credentials file still has keeps them remembered
    /// while no account is named.
    #[tokio::test]
    async fn skipped_claude_logins_are_of_one_account() {
        let tmp = tempfile::tempdir().unwrap();
        let config = config(tmp.path());
        let accounts = AgentAccounts::new(config.clone());
        write_live_claude(tmp.path(), "acct-b", "b@example.com", "live");
        let own = slot_id_for(HarnessId::ClaudeCode, "acct-b");
        let before = slot_id_for(HarnessId::ClaudeCode, "acct-c");
        let remembered = || lock(&accounts.inner.skipped_claude).clone();
        accounts.set_skipped_claude_login(Some(SkippedClaudeLogin::new(&before, "rt-c")));

        let first = claude_slot("acct-a", "a@example.com", "rt-a", 0);
        accounts.skip_replaced_claude_login(&first);
        let mut skipped = SkippedClaudeLogin::new(&own, "rt-a");
        assert_eq!(remembered(), Some(skipped.clone()));
        let second = claude_slot("acct-new", "new@example.com", "rt-new", 0);
        accounts.skip_replaced_claude_login(&second);
        skipped.add_refresh("rt-new");
        assert_eq!(remembered(), Some(skipped.clone()));

        write(&config.claude_config_file, "{}");
        for slot in [&first, &second] {
            write(&config.claude_creds_file(), &slot.credentials.to_string());
            accounts.list(false).await.unwrap();
            assert_eq!(remembered(), Some(skipped.clone()), "{}", slot.id);
        }
        write(&config.claude_creds_file(), "{}");
        accounts.list(false).await.unwrap();
        assert_eq!(remembered(), None);
    }

    /// One login is kept on disk as it always was, and read so. More are kept
    /// once each, up to a number, and the first of them always.
    #[test]
    fn skipped_claude_logins_are_kept_with_the_first() {
        let first = SkippedClaudeLogin::hash("rt-0");
        let old = serde_json::json!({ "slot": "own", "refreshSha256": first });
        let mut skipped: SkippedClaudeLogin = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(skipped, SkippedClaudeLogin::new("own", "rt-0"));
        skipped.add_refresh("rt-0");
        assert_eq!(serde_json::to_value(&skipped).unwrap(), old);

        for _ in 0..2 {
            skipped.add_refresh("rt-1");
        }
        let two = serde_json::json!({
            "slot": "own",
            "refreshSha256": first,
            "extraRefreshSha256": [SkippedClaudeLogin::hash("rt-1")],
        });
        assert_eq!(serde_json::to_value(&skipped).unwrap(), two);
        assert_eq!(
            serde_json::from_value::<SkippedClaudeLogin>(two).unwrap(),
            skipped
        );
        for token in ["rt-0", "rt-1"] {
            assert!(skipped.matches("own", token), "{token}");
            assert!(!skipped.matches("other", token), "{token}");
        }
        assert!(!skipped.matches("own", "rt-2"));

        // Two more than there is room for.
        let last = MAX_EXTRA_SKIPPED_CLAUDE_HASHES + 2;
        for n in 2..=last {
            skipped.add_refresh(&format!("rt-{n}"));
        }
        assert_eq!(
            skipped.extra_refresh_sha256.len(),
            MAX_EXTRA_SKIPPED_CLAUDE_HASHES
        );
        for n in 0..=last {
            let kept = !(1..=2).contains(&n);
            assert_eq!(skipped.matches("own", &format!("rt-{n}")), kept, "rt-{n}");
        }
    }

    /// What was skipped is forgotten once the account has a login of its own,
    /// which is saved, or is signed out; and not by another agent's login, or
    /// while the credentials file still has it or can't be read.
    #[tokio::test]
    async fn a_skipped_claude_login_is_forgotten_with_another_one_live() {
        for signed_out in [true, false] {
            let tmp = tempfile::tempdir().unwrap();
            let config = config(tmp.path());
            let [other, own] = write_mixed_claude(tmp.path(), true);
            let accounts = AgentAccounts::new(config.clone());
            let skipped = Some(SkippedClaudeLogin::new(&own.id, "rt-a"));
            let remembered = || lock(&accounts.inner.skipped_claude).clone();
            let relist = async || {
                *lock(&accounts.inner.claude_credentials) = None;
                accounts.list(false).await.unwrap();
            };
            relist().await;
            assert_eq!(remembered(), skipped);

            let cursor = serde_json::json!({ "apiKey": "key" });
            let cursor = Detected::known("c".into(), own.profile.clone(), cursor);
            accounts
                .snapshot_detected(HarnessId::Cursor, &cursor)
                .unwrap();
            assert_eq!(remembered(), skipped);

            let identity = std::fs::read_to_string(&config.claude_config_file).unwrap();
            for (named, live) in [
                ("{", "{}".into()),
                ("{}", other.credentials.to_string()),
                (identity.as_str(), "{".into()),
            ] {
                write(&config.claude_config_file, named);
                write(&config.claude_creds_file(), &live);
                relist().await;
                assert_eq!(remembered(), skipped, "{named}, {live}");
            }
            write(&config.claude_creds_file(), &other.credentials.to_string());
            accounts
                .forget(HarnessId::ClaudeCode, &other.id)
                .await
                .unwrap();
            assert_eq!(saved_claude(&accounts, &own), Some(own.credentials.clone()));

            if signed_out {
                accounts
                    .forget(HarnessId::ClaudeCode, &own.id)
                    .await
                    .unwrap();
                assert_eq!(saved_claude(&accounts, &own), None);
            } else {
                let new = claude_slot("acct-b", "b@example.com", "rt-new", i64::MAX);
                write(&config.claude_creds_file(), &new.credentials.to_string());
                relist().await;
                assert_eq!(saved_claude(&accounts, &own), Some(new.credentials));
            }
            assert_eq!(remembered(), None);
            assert!(!config.skipped_claude_file().exists());
        }
    }

    /// An account with a slot by its email address and one by its id has one
    /// login, which is saved by its id once the other slot is removed.
    #[tokio::test]
    async fn a_login_of_the_same_claude_account_is_saved_once_its_other_slot_is_removed() {
        let tmp = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(config(tmp.path()));
        write_live_claude(tmp.path(), "acct-b", "b@example.com", "live");
        let by_email = claude_slot("b@example.com", "b@example.com", "rt-live", 1);
        let by_id = claude_slot("acct-b", "b@example.com", "", 0);
        accounts.write_slot(&by_email).unwrap();
        accounts.list(false).await.unwrap();
        assert_eq!(saved_claude(&accounts, &by_id), None);

        accounts
            .forget(HarnessId::ClaudeCode, &by_email.id)
            .await
            .unwrap();
        let saved = saved_claude(&accounts, &by_id).unwrap();
        assert_eq!(saved["claudeAiOauth"]["refreshToken"], "rt-live");
    }

    /// Its own slot's login is saved again, with what else is new in it, and so
    /// is one without a refresh token, which says nothing of whose it is.
    #[tokio::test]
    async fn a_login_no_other_claude_slot_has_is_saved() {
        let tmp = tempfile::tempdir().unwrap();
        let config = config(tmp.path());
        write_live_claude(tmp.path(), "acct-b", "b@example.com", "live");
        let login = |oauth: serde_json::Value| serde_json::json!({ "claudeAiOauth": oauth });
        let without = login(serde_json::json!({ "accessToken": "live" }));
        let empty = login(serde_json::json!({ "accessToken": "live", "refreshToken": "" }));
        let null = login(serde_json::json!({ "accessToken": "live", "refreshToken": null }));
        let theirs = login(serde_json::json!({ "accessToken": "a", "refreshToken": "rt-a" }));
        let own = login(serde_json::json!({ "accessToken": "new", "refreshToken": "rt-b" }));
        for (others, live) in [
            (theirs, own),
            (without.clone(), without),
            (empty.clone(), empty),
            (null.clone(), null),
        ] {
            // Another one each time, which has read nothing before.
            let accounts = AgentAccounts::new(config.clone());
            let mut other = claude_slot("acct-a", "a@example.com", "", 0);
            other.credentials = others;
            let own = claude_slot("acct-b", "b@example.com", "rt-b", 0);
            accounts.write_slot(&other).unwrap();
            accounts.write_slot(&own).unwrap();
            write(&config.claude_creds_file(), &live.to_string());
            accounts.list(false).await.unwrap();
            let slot = accounts.read_slot(HarnessId::ClaudeCode, &own.id);
            assert_eq!(slot.unwrap().credentials, live);
        }
    }

    /// A chat is pinned to a slot only where it holds a login.
    #[tokio::test]
    async fn a_claude_slot_without_a_login_is_not_pinned_to() {
        let tmp = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(config(tmp.path()));
        let mut slot = claude_slot("acct-b", "b@example.com", "rt-b", now_ms() + 3_600_000);
        let login = slot.credentials.clone();
        for (credentials, how) in [
            (login, Some("env")),
            (serde_json::json!({ "claudeAiOauth": null }), None),
            (serde_json::json!({ "mcpOAuth": 1 }), None),
        ] {
            slot.credentials = credentials;
            accounts.write_slot(&slot).unwrap();
            let listed = accounts.list(false).await.unwrap();
            let row = listed.accounts.iter().find(|row| row.id == slot.id);
            let row = row.unwrap();
            assert_eq!(accounts.pin_mechanism(row), how);
            assert_eq!(row.switchable, how.is_some());
        }
    }

    /// Live credentials without a login, though they name the account, are not
    /// saved over the login its slot has; with one, they are.
    #[tokio::test]
    async fn live_credentials_without_a_login_never_replace_a_saved_one() {
        let tmp = tempfile::tempdir().unwrap();
        let config = config(tmp.path());
        write_live_claude(tmp.path(), "acct-a", "a@example.com", "live");
        let saved = claude_slot("acct-a", "a@example.com", "saved", 0);
        for (live, kept) in [
            (serde_json::json!({}), true),
            (serde_json::json!({ "mcpOAuth": 1 }), true),
            (serde_json::json!({ "claudeAiOauth": null }), true),
            (
                serde_json::json!({ "claudeAiOauth": { "refreshToken": "live" } }),
                false,
            ),
        ] {
            let accounts = AgentAccounts::new(config.clone());
            accounts.write_slot(&saved).unwrap();
            write(&config.claude_creds_file(), &live.to_string());
            accounts.list(false).await.unwrap();
            let slot = accounts.read_slot(HarnessId::ClaudeCode, &saved.id);
            let wanted = if kept { &saved.credentials } else { &live };
            assert_eq!(&slot.unwrap().credentials, wanted, "{live}");
        }
    }

    /// Nor are they saved for an account that has no slot, whose row stays. A
    /// slot saved without a login by an older version isn't switched to, and
    /// has the live one saved in it once there is one.
    #[tokio::test]
    async fn a_claude_slot_without_a_login_is_neither_made_nor_switched_to() {
        let tmp = tempfile::tempdir().unwrap();
        let config = config(tmp.path());
        let accounts = AgentAccounts::new(config.clone());
        write_live_claude(tmp.path(), "acct-a", "a@example.com", "live");
        let live = claude_files(&config);
        write(&config.claude_creds_file(), r#"{"mcpOAuth":1}"#);
        let id = slot_id_for(HarnessId::ClaudeCode, "acct-a");
        let listed = accounts.list(false).await.unwrap();
        let row = listed.accounts.iter().find(|row| row.id == id);
        assert!(row.is_some_and(|row| row.active && !row.switchable));
        assert!(accounts.read_slot(HarnessId::ClaudeCode, &id).is_none());
        // Nor by whoever else would save them.
        let mut detected = accounts.detect_claude(None).await.0.unwrap();
        assert!(detected.credentials.is_none());
        detected.credentials = Some(serde_json::json!({ "mcpOAuth": 1 }));
        accounts
            .snapshot_detected(HarnessId::ClaudeCode, &detected)
            .unwrap();
        assert!(accounts.read_slot(HarnessId::ClaudeCode, &id).is_none());

        let mut empty = claude_slot("acct-b", "b@example.com", "", 0);
        empty.credentials = serde_json::json!({});
        accounts.write_slot(&empty).unwrap();
        write_live_claude(tmp.path(), "acct-a", "a@example.com", "live");
        // Another one each time, which has read nothing before.
        let accounts = AgentAccounts::new(config.clone());
        let listed = accounts.list(false).await.unwrap();
        let switchable = |id: &str| {
            let row = listed.accounts.iter().find(|row| row.id == id);
            row.map(|row| row.switchable)
        };
        assert_eq!(switchable(&id), Some(true));
        assert_eq!(switchable(&empty.id), Some(false));
        let refused = accounts.activate(HarnessId::ClaudeCode, &empty.id).await;
        let err = refused.unwrap_err().to_string();
        assert!(err.contains("no saved Claude login for b@example"), "{err}");
        assert_eq!(claude_files(&config), live);

        write_live_claude(tmp.path(), "acct-b", "b@example.com", "again");
        let accounts = AgentAccounts::new(config);
        accounts.list(false).await.unwrap();
        let saved = accounts.read_slot(HarnessId::ClaudeCode, &empty.id);
        let saved = saved.unwrap().credentials;
        assert_eq!(saved["claudeAiOauth"]["accessToken"], "again");
    }

    #[tokio::test]
    async fn switching_to_a_spent_claude_login_is_refused_and_the_live_one_kept() {
        let tmp = tempfile::tempdir().unwrap();
        let (token_url, hits) =
            fixed_server("400 Bad Request", r#"{"error":"invalid_grant"}"#).await;
        let endpoints = ProbeEndpoints {
            claude_token: token_url,
            ..Default::default()
        };
        let accounts =
            AgentAccounts::with_endpoints(config(tmp.path()), endpoints, Default::default());
        write_live_claude(tmp.path(), "acct-a", "a@example.com", "live");
        let dead = claude_slot("acct-b", "b@example.com", "spent", now_ms() - 60_000);
        accounts.write_slot(&dead).unwrap();

        let err = accounts
            .activate(HarnessId::ClaudeCode, &dead.id)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("expired"), "{err}");
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 1);
        let live = read_json(&config(tmp.path()).claude_creds_file()).unwrap();
        assert_eq!(live["claudeAiOauth"]["accessToken"], "live");
        let cfg = read_json(&config(tmp.path()).claude_config_file).unwrap();
        assert_eq!(cfg["oauthAccount"]["accountUuid"], "acct-a");
        // Claude Code's refresh locks are released.
        for lock in
            zeron_harness::claude::refresh_lock::lock_paths(&config(tmp.path()).claude_config_dir)
        {
            assert!(!lock.exists(), "{}", lock.display());
        }
    }

    #[tokio::test]
    async fn a_claude_switch_waits_for_a_refresh_in_flight() {
        let tmp = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(config(tmp.path()));
        write_live_claude(tmp.path(), "acct-a", "a@example.com", "live");
        let other = claude_slot("acct-b", "b@example.com", "rt-b", now_ms() + 3_600_000);
        accounts.write_slot(&other).unwrap();
        // A Claude Code process is saving a refreshed pair.
        let claude_dir = config(tmp.path()).claude_config_dir;
        let [held, _] = zeron_harness::claude::refresh_lock::lock_paths(&claude_dir);
        std::fs::create_dir_all(&held).unwrap();

        let switch = tokio::spawn({
            let accounts = accounts.clone();
            let id = other.id.clone();
            async move { accounts.activate(HarnessId::ClaudeCode, &id).await }
        });
        tokio::time::sleep(Duration::from_millis(400)).await;
        let live = read_json(&config(tmp.path()).claude_creds_file()).unwrap();
        assert_eq!(
            live["claudeAiOauth"]["accessToken"], "live",
            "swapped mid-refresh"
        );

        std::fs::remove_dir(&held).unwrap();
        switch.await.unwrap().unwrap();
        let live = read_json(&config(tmp.path()).claude_creds_file()).unwrap();
        assert_eq!(live["claudeAiOauth"]["refreshToken"], "rt-b");
        assert_eq!(live["mcpOAuth"]["server"], "keep");
    }

    /// [`write_live_claude`] where the sign-in is in a folder of its own, and
    /// what a CLI told of no such folder once left in the config folder.
    fn write_live_claude_elsewhere(root: &Path, sign_in: &Path) -> AgentAccountsConfig {
        write_live_claude(root, "acct-a", "a@example.com", "live");
        let config = AgentAccountsConfig {
            claude_sign_in_dir: Some(sign_in.to_path_buf()),
            ..config(root)
        };
        std::fs::create_dir_all(sign_in).unwrap();
        std::fs::copy(left_behind(&config), config.claude_creds_file()).unwrap();
        write(
            &left_behind(&config),
            r#"{"claudeAiOauth":{"accessToken":"left","refreshToken":"left","expiresAt":1}}"#,
        );
        config
    }

    fn left_behind(config: &AgentAccountsConfig) -> PathBuf {
        config.claude_config_dir.join(".credentials.json")
    }

    /// A login is read, switched and signed out where Claude Code keeps it,
    /// once a refresh saved there is over; the config folder's, which is
    /// another login, is neither read, written nor waited for.
    #[tokio::test]
    async fn a_claude_login_is_changed_in_its_sign_in_folder_alone() {
        use zeron_harness::claude::refresh_lock::lock_paths;
        let tmp = tempfile::tempdir().unwrap();
        let sign_in = tmp.path().join("sign-in");
        let config = write_live_claude_elsewhere(tmp.path(), &sign_in);
        let left = std::fs::read(left_behind(&config)).unwrap();
        let accounts = AgentAccounts::new(config.clone());
        let other = claude_slot("acct-b", "b@example.com", "rt-b", now_ms() + 3_600_000);
        accounts.write_slot(&other).unwrap();
        let [held, _] = lock_paths(&sign_in);
        std::fs::create_dir_all(&held).unwrap();
        let [theirs, _] = lock_paths(&config.claude_config_dir);
        std::fs::create_dir_all(&theirs).unwrap();

        let switch = tokio::spawn({
            let (accounts, id) = (accounts.clone(), other.id.clone());
            async move { accounts.activate(HarnessId::ClaudeCode, &id).await }
        });
        tokio::time::sleep(Duration::from_millis(400)).await;
        let live = read_json(&config.claude_creds_file()).unwrap();
        assert_eq!(
            live["claudeAiOauth"]["accessToken"], "live",
            "swapped mid-refresh"
        );
        std::fs::remove_dir(&held).unwrap();
        let snapshot = switch.await.unwrap().unwrap();

        let active = snapshot.accounts.iter().find(|a| a.active).unwrap();
        assert_eq!(active.email.as_deref(), Some("b@example.com"));
        let live = read_json(&config.claude_creds_file()).unwrap();
        assert_eq!(live["claudeAiOauth"]["refreshToken"], "rt-b");
        assert_eq!(live["mcpOAuth"]["server"], "keep");
        let cfg = read_json(&config.claude_config_file).unwrap();
        assert_eq!(cfg["oauthAccount"]["accountUuid"], "acct-b");
        let saved = accounts
            .read_slot(
                HarnessId::ClaudeCode,
                &slot_id_for(HarnessId::ClaudeCode, "acct-a"),
            )
            .unwrap();
        assert_eq!(saved.credentials["claudeAiOauth"]["accessToken"], "live");
        for lock in lock_paths(&sign_in) {
            assert!(!lock.exists(), "{}", lock.display());
        }

        accounts
            .forget(HarnessId::ClaudeCode, &other.id)
            .await
            .unwrap();
        let live = read_json(&config.claude_creds_file()).unwrap();
        assert!(live.get("claudeAiOauth").is_none(), "{live}");
        assert_eq!(live["mcpOAuth"]["server"], "keep");
        let cfg = read_json(&config.claude_config_file).unwrap();
        assert!(cfg.get("oauthAccount").is_none(), "{cfg}");
        assert_eq!(std::fs::read(left_behind(&config)).unwrap(), left);
    }

    /// Where the sign-in folder can't be written, or made, its login can't be
    /// locked: a switch, a sign-out and a sign-in that would replace it are
    /// refused, naming the folder, and nothing is changed there or anywhere
    /// else. A sign-in to another account, which leaves it alone, is not.
    /// Root writes anywhere: it can't run this.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_claude_login_that_cannot_be_locked_is_never_replaced() {
        use std::os::unix::fs::PermissionsExt;
        // SAFETY: geteuid has no preconditions and cannot fail.
        if unsafe { libc::geteuid() } == 0 {
            eprintln!("skipped: root writes anywhere");
            return;
        }
        let writable = |dir: &Path, yes: bool| {
            let mode = if yes { 0o755 } else { 0o555 };
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        for made in [true, false] {
            let tmp = tempfile::tempdir().unwrap();
            let shut = tmp.path().join("shut");
            let sign_in = shut.join("sign-in");
            let config = write_live_claude_elsewhere(tmp.path(), &sign_in);
            if !made {
                std::fs::remove_dir_all(&sign_in).unwrap();
            }
            let accounts = AgentAccounts::new(config.clone());
            let same = claude_slot("acct-a", "a@example.com", "rt-a", now_ms() + 3_600_000);
            let other = claude_slot("acct-b", "b@example.com", "rt-b", now_ms() + 3_600_000);
            accounts.write_slot(&same).unwrap();
            accounts.write_slot(&other).unwrap();
            let files = [
                config.claude_creds_file(),
                config.claude_config_file.clone(),
                left_behind(&config),
            ];
            let kept = || files.each_ref().map(|file| std::fs::read(file).ok());
            let before = kept();
            let closed = if made { &sign_in } else { &shut };
            writable(closed, false);

            let refused = [
                accounts
                    .activate(HarnessId::ClaudeCode, &other.id)
                    .await
                    .err(),
                accounts.adopt_if_live(&same).await.err(),
                accounts
                    .sign_out(HarnessId::ClaudeCode, None, "acct-a")
                    .await
                    .err(),
            ];
            let spared = accounts.adopt_if_live(&other).await;
            writable(closed, true);
            for err in refused {
                let err = err.expect("refused").to_string();
                assert!(err.contains(sign_in.to_str().unwrap()), "{err}");
                assert!(err.contains("isn't allowed to write"), "{err}");
            }
            spared.unwrap();
            assert_eq!(kept(), before, "made: {made}");
        }
    }

    /// A refresh that never ends in the sign-in folder fails the switch.
    #[tokio::test(start_paused = true)]
    async fn a_refresh_in_flight_in_the_sign_in_folder_is_never_passed_over() {
        use zeron_harness::claude::refresh_lock::lock_paths;
        let tmp = tempfile::tempdir().unwrap();
        let config = AgentAccountsConfig {
            claude_sign_in_dir: Some(tmp.path().join("sign-in")),
            ..config(tmp.path())
        };
        let accounts = AgentAccounts::new(config.clone());
        let [held, _] = lock_paths(&tmp.path().join("sign-in"));
        std::fs::create_dir_all(&held).unwrap();
        let busy = accounts.lock_claude().await.err().unwrap();
        assert!(busy.to_string().contains("still saving"), "{busy}");
        for lock in lock_paths(&config.claude_config_dir) {
            assert!(!lock.exists(), "{}", lock.display());
        }
    }

    /// The sign-in folder is locked by each path that leads to it, and no
    /// other folder is, nor need it be one that can be written.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_claude_login_is_locked_by_each_path_of_its_folder_alone() {
        use std::os::unix::fs::PermissionsExt;
        use zeron_harness::claude::refresh_lock::lock_paths;
        let tmp = tempfile::tempdir().unwrap();
        let [sign_in, again, other, gone] =
            ["sign-in", "again", "other", "gone"].map(|name| tmp.path().join(name));
        for dir in [&sign_in, &other] {
            std::fs::create_dir(dir).unwrap();
        }
        // In place of a bind mount, which leads to it as well.
        std::os::unix::fs::symlink(&sign_in, &again).unwrap();
        let others = [&other, &again, &gone].map(PathBuf::as_path);
        assert_eq!(claude_lock_dirs(&sign_in, others), [&*sign_in, &*again]);
        assert_eq!(claude_lock_dirs(&gone, others), [&*gone, &*gone]);
        assert!(!gone.exists());

        for (config_dir, held) in [(&again, true), (&other, false)] {
            let mode = |mode| {
                std::fs::set_permissions(&other, std::fs::Permissions::from_mode(mode)).unwrap();
            };
            mode(0o555);
            let config = AgentAccountsConfig {
                claude_config_dir: config_dir.clone(),
                claude_sign_in_dir: Some(sign_in.clone()),
                ..config(tmp.path())
            };
            let claude = AgentAccounts::new(config).lock_claude().await;
            mode(0o755);
            let claude = claude.unwrap();
            for (dir, held) in [(&sign_in, true), (config_dir, held)] {
                for lock in lock_paths(dir) {
                    assert_eq!(lock.exists(), held, "{}", lock.display());
                }
            }
            drop(claude);
            for lock in lock_paths(&sign_in) {
                assert!(!lock.exists(), "{}", lock.display());
            }
        }
    }

    /// A switch refused for an identity file that can't be read has replaced
    /// no credentials: the next list would save them as the old account's.
    #[tokio::test]
    async fn a_switch_refused_for_its_identity_file_replaces_no_credentials() {
        let tmp = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(config(tmp.path()));
        write_live_claude(tmp.path(), "acct-a", "a@example.com", "live");
        let other = claude_slot("acct-b", "b@example.com", "rt-b", now_ms() + 3_600_000);
        accounts.write_slot(&other).unwrap();
        for broken in ["{\"oauthAcc", "[]"] {
            write(&config(tmp.path()).claude_config_file, broken);
            let refused = accounts.activate(HarnessId::ClaudeCode, &other.id).await;
            assert!(refused.is_err(), "{broken}");
            let live = read_json(&config(tmp.path()).claude_creds_file()).unwrap();
            assert_eq!(live["claudeAiOauth"]["accessToken"], "live", "{broken}");
        }
    }

    /// The files of a Claude login: its identity's and its credentials'.
    fn claude_files(config: &AgentAccountsConfig) -> [Option<serde_json::Value>; 2] {
        [&config.claude_config_file, &config.claude_creds_file()].map(|file| read_json(file))
    }

    /// Whether a file staged to replace the identity file is still beside it.
    fn left_staged(config: &AgentAccountsConfig) -> bool {
        let dir = config.claude_config_file.parent().unwrap();
        std::fs::read_dir(dir).unwrap().any(|entry| {
            let name = entry.unwrap().file_name().into_string().unwrap();
            name.ends_with(".tmp")
        })
    }

    /// The config folder is made for the identity file where only the sign-in
    /// folder is there yet.
    #[tokio::test]
    async fn a_claude_switch_makes_the_folder_of_its_identity_file() {
        let tmp = tempfile::tempdir().unwrap();
        let named = tmp.path().join("not").join("made");
        let config = AgentAccountsConfig {
            claude_config_file: named.join(".claude.json"),
            claude_sign_in_dir: Some(tmp.path().join("sign-in")),
            ..config(tmp.path())
        };
        let accounts = AgentAccounts::new(config.clone());
        let slot = claude_slot("acct-b", "b@example.com", "rt-b", now_ms() + 3_600_000);
        accounts.write_slot(&slot).unwrap();

        let snapshot = accounts
            .activate(HarnessId::ClaudeCode, &slot.id)
            .await
            .unwrap();
        let active = snapshot.accounts.iter().find(|a| a.active).unwrap();
        assert_eq!(active.id, slot.id);
        let [identity, credentials] = claude_files(&config).map(Option::unwrap);
        assert_eq!(identity["oauthAccount"]["accountUuid"], "acct-b");
        assert_eq!(credentials["claudeAiOauth"]["refreshToken"], "rt-b");
        assert!(!left_staged(&config));
    }

    /// Where the identity file can't be written though the credentials can, a
    /// switch and a sign-out are refused and change neither: the next list
    /// still saves the live account's own tokens as its own. Root writes
    /// anywhere: it can't run this.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_claude_login_whose_identity_cannot_be_written_is_never_replaced() {
        use std::os::unix::fs::PermissionsExt;
        // SAFETY: geteuid has no preconditions and cannot fail.
        if unsafe { libc::geteuid() } == 0 {
            eprintln!("skipped: root writes anywhere");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let sign_in = tmp.path().join("sign-in");
        let mut config = write_live_claude_elsewhere(tmp.path(), &sign_in);
        let shut = tmp.path().join("shut");
        let identity = shut.join(".claude.json");
        std::fs::create_dir(&shut).unwrap();
        std::fs::rename(&config.claude_config_file, &identity).unwrap();
        config.claude_config_file = identity.clone();
        let mode = |dir: &Path, mode| {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        mode(&sign_in, 0o700);
        let accounts = AgentAccounts::new(config.clone());
        let other = claude_slot("acct-b", "b@example.com", "rt-b", now_ms() + 3_600_000);
        accounts.write_slot(&other).unwrap();
        accounts.list(false).await.unwrap();
        let saved = || {
            let id = slot_id_for(HarnessId::ClaudeCode, "acct-a");
            let slot = accounts.read_slot(HarnessId::ClaudeCode, &id).unwrap();
            (slot.credentials, slot.claude_config)
        };
        let (before, slot) = (claude_files(&config), saved());
        assert_eq!(slot.0["claudeAiOauth"]["accessToken"], "live");
        mode(&shut, 0o555);

        let switched = accounts.activate(HarnessId::ClaudeCode, &other.id).await;
        let after_switch = claude_files(&config);
        let signed_out = accounts
            .sign_out(HarnessId::ClaudeCode, None, "acct-a")
            .await;
        let after_sign_out = claude_files(&config);
        let listed = accounts.list(false).await;
        mode(&shut, 0o755);
        for err in [switched.err(), signed_out.err()] {
            let err = err.expect("refused").to_string();
            assert!(err.contains(identity.to_str().unwrap()), "{err}");
        }
        assert_eq!(after_switch, before);
        assert_eq!(after_sign_out, before);
        let listed = listed.unwrap();
        let active = listed.accounts.iter().find(|a| a.active).unwrap();
        assert_eq!(active.email.as_deref(), Some("a@example.com"));
        assert_eq!(saved(), slot);
        assert!(!left_staged(&config));
    }

    /// An identity file that can't be replaced once the credentials are puts
    /// back what credentials there were, and none where there were none.
    #[tokio::test]
    async fn claude_credentials_are_put_back_when_the_identity_is_not_replaced() {
        for (signed_in, breaks_at) in [(true, 1), (true, 2), (false, 1), (false, 2)] {
            let tmp = tempfile::tempdir().unwrap();
            let sign_in = tmp.path().join("sign-in");
            let config = write_live_claude_elsewhere(tmp.path(), &sign_in);
            if !signed_in {
                std::fs::remove_file(config.claude_creds_file()).unwrap();
            }
            let before = read_json(&config.claude_creds_file());
            let accounts = AgentAccounts::new(config.clone());
            let claude = accounts.lock_claude().await.unwrap();
            let was = accounts.read_claude_credentials(&claude.store).await;
            let new = serde_json::json!({ "claudeAiOauth": { "refreshToken": "rt-b" } });
            // The change is made once ahead of the credentials, and again
            // after them if the file is no longer as it was. A folder in its
            // place stops it being read (1) or replaced (2).
            let made = std::sync::atomic::AtomicUsize::new(0);
            let file = &config.claude_config_file;
            let refused = accounts
                .replace_claude_login(&claude, &was, ClaudeChange::SignIn(&new), |map| {
                    map.insert("oauthAccount".into(), "new".into());
                    let nth = made.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                    if nth == breaks_at {
                        std::fs::remove_file(file).unwrap();
                        std::fs::create_dir(file).unwrap();
                    } else {
                        write(file, r#"{"numStartups":2}"#);
                    }
                })
                .await;
            let case = format!("signed in: {signed_in}, breaks at: {breaks_at}");
            let err = refused.expect_err(&case).to_string();
            assert!(err.contains(file.to_str().unwrap()), "{case}: {err}");
            assert_eq!(made.into_inner(), breaks_at, "{case}");
            assert_eq!(read_json(&config.claude_creds_file()), before, "{case}");
            assert_eq!(config.claude_creds_file().exists(), signed_in, "{case}");
            assert!(!left_staged(&config), "{case}");
        }
    }

    /// Where they can't be put back either that is told, and which file has
    /// the new login, but not what it is.
    #[tokio::test]
    async fn claude_credentials_that_are_not_put_back_are_told() {
        for signed_in in [true, false] {
            let tmp = tempfile::tempdir().unwrap();
            let config = write_live_claude_elsewhere(tmp.path(), &tmp.path().join("sign-in"));
            if !signed_in {
                std::fs::remove_file(config.claude_creds_file()).unwrap();
            }
            let accounts = AgentAccounts::new(config.clone());
            let claude = accounts.lock_claude().await.unwrap();
            let was = accounts.read_claude_credentials(&claude.store).await;
            let new = serde_json::json!({ "claudeAiOauth": { "refreshToken": "rt-secret" } });
            let made = std::sync::atomic::AtomicUsize::new(0);
            let [identity, creds] = [&config.claude_config_file, &config.claude_creds_file()];
            let refused = accounts
                .replace_claude_login(&claude, &was, ClaudeChange::SignIn(&new), |map| {
                    map.insert("oauthAccount".into(), "new".into());
                    // The second time is after the credentials were written.
                    if made.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                        write(identity, r#"{"numStartups":2}"#);
                    } else {
                        for file in [identity, creds] {
                            std::fs::remove_file(file).unwrap();
                            std::fs::create_dir(file).unwrap();
                        }
                    }
                })
                .await;
            let err = refused.unwrap_err().to_string();
            let left = format!(
                "{} may still hold the login that was just written",
                creds.display()
            );
            for told in [identity.to_str().unwrap(), &left, "/login"] {
                assert!(err.contains(told), "{told}: {err}");
            }
            for not in ["rt-secret", "Keychain"] {
                assert!(!err.contains(not), "{not}: {err}");
            }
        }
    }

    /// What Claude Code writes in its identity file while the credentials are
    /// replaced is kept.
    #[tokio::test]
    async fn an_identity_file_written_meanwhile_is_merged_into_anew() {
        let tmp = tempfile::tempdir().unwrap();
        let config = write_live_claude_elsewhere(tmp.path(), &tmp.path().join("sign-in"));
        let accounts = AgentAccounts::new(config.clone());
        let claude = accounts.lock_claude().await.unwrap();
        let was = accounts.read_claude_credentials(&claude.store).await;
        let new = serde_json::json!({ "claudeAiOauth": { "refreshToken": "rt-b" } });
        accounts
            .replace_claude_login(&claude, &was, ClaudeChange::SignIn(&new), |map| {
                map.insert("oauthAccount".into(), "new".into());
                write(&config.claude_config_file, r#"{"numStartups":2}"#);
            })
            .await
            .unwrap();
        assert_eq!(
            claude_files(&config),
            [
                Some(serde_json::json!({ "numStartups": 2, "oauthAccount": "new" })),
                Some(new)
            ]
        );
    }

    /// Settings that name another folder once the login is locked move
    /// nothing: what is saved, compared, replaced and listed is the locked
    /// store's.
    #[tokio::test]
    async fn a_locked_claude_login_is_the_one_changed_though_the_settings_change() {
        let tmp = tempfile::tempdir().unwrap();
        let [first, then] = ["first", "then"].map(|name| tmp.path().join(name));
        write_live_claude(&first, "acct-a", "a@example.com", "live-a");
        write_live_claude(&then, "acct-c", "c@example.com", "live-c");
        let [first, then] = [config(&first), config(&then)];
        let untouched = claude_files(&then);
        let (token_url, refreshes) = fixed_server("400 Bad Request", "{}").await;
        let endpoints = ProbeEndpoints {
            claude_token: token_url,
            ..Default::default()
        };
        // The settings of now, and the lock of before they changed.
        let accounts = AgentAccounts::with_endpoints(then.clone(), endpoints, Default::default());
        let claude = AgentAccounts::new(first.clone())
            .lock_claude()
            .await
            .unwrap();
        let slot_of = |key: &str| {
            accounts.read_slot(
                HarnessId::ClaudeCode,
                &slot_id_for(HarnessId::ClaudeCode, key),
            )
        };

        // Of the live account, so not renewed, spent as it is.
        let spent = claude_slot("acct-a", "a@example.com", "spent", 1);
        accounts
            .revive_claude_slot(spent, &claude.store)
            .await
            .unwrap();
        assert_eq!(refreshes.load(std::sync::atomic::Ordering::SeqCst), 0);

        let [again, theirs] =
            ["acct-a", "acct-c"].map(|key| claude_slot(key, "x@example.com", "adopted", 2));
        accounts.adopt_locked(&theirs, Some(&claude)).await.unwrap();
        let live = || read_json(&first.claude_creds_file()).unwrap();
        assert_eq!(live()["claudeAiOauth"]["accessToken"], "live-a");
        accounts.adopt_locked(&again, Some(&claude)).await.unwrap();
        assert_eq!(live()["claudeAiOauth"]["refreshToken"], "adopted");

        let other = claude_slot("acct-b", "b@example.com", "rt-b", now_ms() + 3_600_000);
        accounts.write_slot(&other).unwrap();
        let snapshot = accounts
            .activate_locked(HarnessId::ClaudeCode, &other.id, Some(&claude))
            .await
            .unwrap();
        let active: Vec<_> = snapshot.accounts.iter().filter(|a| a.active).collect();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].id, other.id);
        assert_eq!(live()["claudeAiOauth"]["refreshToken"], "rt-b");
        let saved = slot_of("acct-a").expect("saved before it was replaced");
        assert_eq!(
            saved.credentials["claudeAiOauth"]["refreshToken"],
            "adopted"
        );
        assert!(slot_of("acct-c").is_none());
        assert_eq!(claude_files(&then), untouched);
    }

    /// Credentials read a moment ago are no other store's.
    #[tokio::test]
    async fn cached_claude_credentials_are_of_the_store_asked_for() {
        let tmp = tempfile::tempdir().unwrap();
        let config = write_live_claude_elsewhere(tmp.path(), &tmp.path().join("sign-in"));
        let accounts = AgentAccounts::new(config.clone());
        let store = config.claude_store();
        let other = ClaudeStore {
            sign_in_dir: config.claude_config_dir.clone(),
            ..store.clone()
        };
        for (store, token) in [(&store, "live"), (&other, "left"), (&store, "live")] {
            let (read, _) = accounts
                .read_claude_credentials_cached(store, "acct-a")
                .await;
            assert_eq!(read.unwrap()["claudeAiOauth"]["accessToken"], token);
        }
    }

    /// Where Claude Code keeps its login is looked up at each use, by an
    /// administrator's word, then its home's settings', then the process's;
    /// and never on this machine for a config of a test's. The Keychain entry
    /// is named by the words that name the folder, and by none where none do.
    #[cfg(unix)]
    #[test]
    fn a_claude_login_is_looked_up_where_claude_code_keeps_it() {
        use zeron_harness::claude::refresh_lock::login_store_over;
        const SIGN_IN: &str = "CLAUDE_SECURESTORAGE_CONFIG_DIR";
        const CONFIG: &str = "CLAUDE_CONFIG_DIR";
        let tmp = tempfile::tempdir().unwrap();
        let isolated = AgentAccountsConfig::isolated(tmp.path());
        assert_eq!(
            isolated.claude_store_by(|| unreachable!("one is named")),
            ClaudeStore {
                sign_in_dir: tmp.path().join("claude"),
                config_file: tmp.path().join("claude.json"),
                keychain_service: None,
            }
        );

        let detected = AgentAccountsConfig::detect(tmp.path());
        assert_eq!(detected.claude_sign_in_dir, None);
        let [files, keychain] =
            [None, Some("another".to_owned())].map(|service| AgentAccountsConfig {
                claude_keychain_service: service,
                ..detected.clone()
            });
        let named = |vars: &[(&str, &str)]| -> std::collections::BTreeMap<String, String> {
            vars.iter()
                .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                .collect()
        };
        let home = tmp.path().join("home");
        let settings = home.join(".claude").join("settings.json");
        let found = |managed: &[(&str, &str)], said: &[(&str, &str)]| {
            // Nothing of this process's own is a word of the test's.
            let none = [
                ("HOME", home.to_str().unwrap()),
                (SIGN_IN, ""),
                (CONFIG, ""),
            ];
            let env = named(&[&none[..], said].concat());
            let found = || login_store_over(&named(managed), &env);
            let store = keychain.claude_store_by(found);
            assert_eq!(store.config_file, home.join(".claude.json"));
            let by_file = files.claude_store_by(found);
            assert_eq!(by_file.keychain_service, None);
            assert_eq!(by_file.sign_in_dir, store.sign_in_dir);
            (store.sign_in_dir, store.keychain_service.unwrap())
        };
        let at = |dir: &str, digest: &str| {
            (
                PathBuf::from(dir),
                format!("Claude Code-credentials-{digest}"),
            )
        };
        write(&settings, "{}");
        assert_eq!(
            found(&[], &[]),
            (home.join(".claude"), "Claude Code-credentials".to_owned())
        );
        let default = home.join(".claude");
        let (dir, service) = found(&[], &[(SIGN_IN, default.to_str().unwrap())]);
        assert_eq!(dir, default);
        assert!(service.starts_with("Claude Code-credentials-"), "{service}");
        assert_eq!(found(&[], &[(SIGN_IN, "/own")]), at("/own", "4840ee37"));
        assert_eq!(found(&[], &[(SIGN_IN, "/own/")]), at("/own/", "01026b41"));
        let theirs = [(CONFIG, "/theirs")];
        assert_eq!(found(&theirs, &[]), at("/theirs", "2f711b7c"));
        assert_eq!(found(&theirs, &[(SIGN_IN, "/own")]), at("/own", "4840ee37"));
        write(
            &settings,
            &serde_json::json!({ "env": { SIGN_IN: "/homes" } }).to_string(),
        );
        assert_eq!(found(&[], &[(SIGN_IN, "/own")]), at("/homes", "191d78f3"));
        let admins = [(SIGN_IN, "/admins"), (CONFIG, "/theirs")];
        assert_eq!(
            found(&admins, &[(SIGN_IN, "/own")]),
            at("/admins", "40bbcd59")
        );
        assert_eq!(found(&[(SIGN_IN, " ")], &[]), at("/homes", "191d78f3"));
    }

    #[tokio::test]
    async fn the_live_claude_grant_is_never_refreshed_when_its_identity_is_unreadable() {
        let tmp = tempfile::tempdir().unwrap();
        let (usage_url, _) = fixed_server("401 Unauthorized", "{}").await;
        let (token_url, refreshes) = fixed_server(
            "200 OK",
            r#"{"access_token":"x","refresh_token":"y","expires_in":3600}"#,
        )
        .await;
        let endpoints = ProbeEndpoints {
            claude_usage: usage_url,
            claude_token: token_url,
            ..Default::default()
        };
        let accounts =
            AgentAccounts::with_endpoints(config(tmp.path()), endpoints, Default::default());
        write_live_claude(tmp.path(), "acct-a", "a@example.com", "live");
        accounts.list(false).await.unwrap();
        // Claude Code is mid-rewrite of ~/.claude.json: no live identity, so
        // the slot reads as inactive — but it shares the CLI's refresh token.
        write(&config(tmp.path()).claude_config_file, "{\"oauthAcc");

        accounts.list(true).await.unwrap();
        assert_eq!(refreshes.load(std::sync::atomic::Ordering::SeqCst), 0);
        let slot = accounts
            .read_slot(
                HarnessId::ClaudeCode,
                &slot_id_for(HarnessId::ClaudeCode, "acct-a"),
            )
            .unwrap();
        assert_eq!(slot.credentials["claudeAiOauth"]["refreshToken"], "rt-live");
    }

    #[tokio::test]
    async fn a_saved_claude_slot_refresh_records_the_new_refresh_token_lifetime() {
        let tmp = tempfile::tempdir().unwrap();
        let (token_url, _) = fixed_server(
            "200 OK",
            r#"{"access_token":"fresh","refresh_token":"rt2","expires_in":3600,"refresh_token_expires_in":86400}"#,
        )
        .await;
        let endpoints = ProbeEndpoints {
            claude_token: token_url,
            ..Default::default()
        };
        let accounts =
            AgentAccounts::with_endpoints(config(tmp.path()), endpoints, Default::default());
        let mut slot = claude_slot("acct-b", "b@example.com", "rt1", now_ms() - 60_000);
        slot.credentials["claudeAiOauth"]["refreshTokenExpiresAt"] = 1.into();
        accounts.write_slot(&slot).unwrap();

        let fresh = accounts
            .revive_claude_slot(slot, &config(tmp.path()).claude_store())
            .await
            .unwrap();
        let oauth = &fresh.credentials["claudeAiOauth"];
        assert_eq!(oauth["accessToken"], "fresh");
        assert_eq!(oauth["refreshToken"], "rt2");
        assert!(oauth["refreshTokenExpiresAt"].as_i64().unwrap() > now_ms() + 80_000_000);
    }

    #[tokio::test]
    async fn re_signing_in_the_live_account_replaces_its_dead_tokens() {
        let tmp = tempfile::tempdir().unwrap();
        let (token_url, _server) = token_server().await;
        let accounts = loopback_accounts(tmp.path(), token_url);
        write_live_claude(tmp.path(), "acct-new", "new@example.com", "dead");
        accounts.list(false).await.unwrap();

        sign_in_new_account(&accounts).await;

        // The fresh tokens are live (not clobbered by a re-snapshot of the
        // dead ones), shared MCP OAuth survives, and so does the slot.
        let creds = read_json(&config(tmp.path()).claude_creds_file()).unwrap();
        assert_eq!(creds["claudeAiOauth"]["accessToken"], "access");
        assert_eq!(creds["mcpOAuth"]["server"], "keep");
        let snapshot = accounts.list(false).await.unwrap();
        let rows: Vec<_> = snapshot
            .accounts
            .iter()
            .filter(|a| a.harness == HarnessId::ClaudeCode)
            .collect();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].active);
        let slot = accounts
            .read_slots(HarnessId::ClaudeCode)
            .into_iter()
            .next()
            .unwrap();
        assert_eq!(slot.credentials["claudeAiOauth"]["accessToken"], "access");
    }

    #[tokio::test]
    async fn signing_in_another_account_leaves_the_live_login_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let (token_url, _server) = token_server().await;
        let accounts = loopback_accounts(tmp.path(), token_url);
        write_live_claude(tmp.path(), "acct-bob", "bob@example.com", "bob-token");
        accounts.list(false).await.unwrap();

        sign_in_new_account(&accounts).await;

        let creds = read_json(&config(tmp.path()).claude_creds_file()).unwrap();
        assert_eq!(creds["claudeAiOauth"]["accessToken"], "bob-token");
        let snapshot = accounts.list(false).await.unwrap();
        assert!(
            snapshot
                .accounts
                .iter()
                .any(|a| a.email.as_deref() == Some("new@example.com") && !a.active)
        );
        assert!(
            snapshot
                .accounts
                .iter()
                .any(|a| a.email.as_deref() == Some("bob@example.com") && a.active)
        );
    }

    /// A failed exchange reports its status only — never the provider's
    /// body — on the browser page and in the poll.
    #[tokio::test]
    async fn a_failed_claude_exchange_never_echoes_the_response_body() {
        let tmp = tempfile::tempdir().unwrap();
        let (token_url, _server) = token_server().await;
        let endpoints = ProbeEndpoints {
            claude_loopback_token: token_url,
            claude_profile: "http://127.0.0.1:9/profile".into(),
            ..Default::default()
        };
        let accounts =
            AgentAccounts::with_endpoints(config(tmp.path()), endpoints, Default::default());
        let start = accounts.start_login(HarnessId::ClaudeCode).await.unwrap();
        let port = start.callback_port.unwrap();
        let state = reqwest::Url::parse(&start.url)
            .unwrap()
            .query_pairs()
            .find(|(k, _)| k == "state")
            .unwrap()
            .1
            .into_owned();
        let page = browser_get(port, &format!("/callback?code=leaky-code&state={state}")).await;
        assert!(page.starts_with("HTTP/1.1 400"), "{page}");
        assert!(!page.contains("LEAKED"), "{page}");
        assert!(!page.contains("invalid_grant"), "{page}");
        assert!(
            page.contains("Anthropic rejected the code (400 Bad Request) — try again."),
            "{page}"
        );
        let poll = poll_until_settled(&accounts, &start.login_id).await;
        assert_eq!(poll.status, AgentLoginStatus::Error);
        let message = poll.message.unwrap();
        assert_eq!(
            message,
            "Anthropic rejected the code (400 Bad Request) — try again."
        );
    }

    #[tokio::test]
    async fn a_refused_claude_callback_is_an_error_not_a_silent_reset() {
        let tmp = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(config(tmp.path()));
        let start = accounts.start_login(HarnessId::ClaudeCode).await.unwrap();
        let port = start.callback_port.unwrap();
        let state = reqwest::Url::parse(&start.url)
            .unwrap()
            .query_pairs()
            .find(|(k, _)| k == "state")
            .unwrap()
            .1
            .into_owned();
        let response = browser_get(
            port,
            &format!(
                "/callback?error=access_denied&error_description=User%20declined&state={state}"
            ),
        )
        .await;
        assert!(response.starts_with("HTTP/1.1 400"), "{response}");
        let poll = poll_until_settled(&accounts, &start.login_id).await;
        assert_eq!(poll.status, AgentLoginStatus::Error);
        assert!(poll.message.unwrap().contains("User declined"));
    }

    #[tokio::test]
    async fn a_relayed_callback_reaches_only_the_requesters_login_port() {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
        let tmp = tempfile::tempdir().unwrap();
        let routes = zeron_preview::login::CallbackRoutes::default();
        let accounts = AgentAccounts::with_callback_routes(config(tmp.path()), routes.clone());
        // The CLI's loopback listener, waiting for the browser.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let cli = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = socket.read(&mut buf).await.unwrap();
            let request = String::from_utf8_lossy(&buf[..n]).into_owned();
            socket
                .write_all(b"HTTP/1.1 302 Found\r\nLocation: https://example.com/done\r\n\r\n")
                .await
                .unwrap();
            request
        });
        routes.register("login-1", port, "phone", Duration::from_secs(60));
        // Another device, an unknown login, or a request that isn't a plain
        // path go nowhere.
        for (login, requester, path) in [
            ("login-1", "laptop", "/callback"),
            ("login-2", "phone", "/callback"),
            ("login-1", "phone", "/callback HTTP/1.1\r\nX: y"),
            ("login-1", "phone", "http://evil/"),
        ] {
            let refused = accounts.relay_callback(login, requester, path).await;
            assert!(refused.is_err(), "{login} {requester} {path:?}");
        }
        // The phone's relay lands on the CLI exactly as the browser would.
        let relayed = accounts
            .relay_callback("login-1", "phone", "/callback?code=abc&state=xyz")
            .await
            .unwrap();
        assert_eq!(relayed.status, 302);
        assert_eq!(
            relayed.location.as_deref(),
            Some("https://example.com/done")
        );
        let request = cli.await.unwrap();
        assert!(request.starts_with("GET /callback?code=abc&state=xyz HTTP/1.1\r\n"));
    }

    #[tokio::test]
    async fn a_login_for_another_device_publishes_its_callback_until_it_ends() {
        let tmp = tempfile::tempdir().unwrap();
        let routes = zeron_preview::login::CallbackRoutes::default();
        let accounts = AgentAccounts::with_callback_routes(config(tmp.path()), routes.clone());
        // A local login publishes nothing.
        let local = accounts.start_login(HarnessId::ClaudeCode).await.unwrap();
        assert!(!routes.is_registered(&local.login_id));
        accounts.cancel_login(&local.login_id);
        // A login started for device-a serves its port to device-a only.
        let remote = accounts
            .start_login_for(HarnessId::ClaudeCode, Some("device-a"))
            .await
            .unwrap();
        assert!(remote.callback_port.is_some());
        assert!(routes.is_registered(&remote.login_id));
        accounts.cancel_login(&remote.login_id);
        assert!(!routes.is_registered(&remote.login_id));
    }

    /// A capture sink that records what it is handed (the vault upload in
    /// production), failing with `fail` when given.
    fn recording_sink(
        fail: Option<&'static str>,
    ) -> (CaptureSink, Arc<Mutex<Vec<serde_json::Value>>>) {
        let got = Arc::new(Mutex::new(Vec::new()));
        let log = got.clone();
        let sink: CaptureSink = Arc::new(move |value| {
            let log = log.clone();
            Box::pin(async move {
                lock(&log).push(value);
                fail.map_or(Ok(()), |message| Err(message.to_string()))
            })
        });
        (sink, got)
    }

    /// [`poll_until_settled`] with room for a spawned CLI's own timing.
    #[cfg(unix)]
    async fn poll_until_settled_slowly(accounts: &AgentAccounts, login_id: &str) -> AgentLoginPoll {
        for _ in 0..200 {
            let poll = accounts.poll_login(login_id).await.unwrap();
            if poll.status != AgentLoginStatus::Pending {
                return poll;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("login never settled");
    }

    #[cfg(unix)]
    fn no_sign_in_homes_left(root: &Path) -> bool {
        std::fs::read_dir(config(root).root_dir())
            .map(|entries| {
                entries
                    .flatten()
                    .all(|e| !e.file_name().to_string_lossy().starts_with(".login-"))
            })
            .unwrap_or(true)
    }

    #[tokio::test]
    async fn claude_capture_hands_off_tokens_without_touching_this_device() {
        let tmp = tempfile::tempdir().unwrap();
        let (token_url, _server) = token_server().await;
        let accounts = loopback_accounts(tmp.path(), token_url);
        // No live login: a regular sign-in would go live here at once.
        let (sink, captured) = recording_sink(None);
        let start = accounts
            .start_capture_login(HarnessId::ClaudeCode, sink)
            .await
            .unwrap();
        assert_eq!(start.mode, AgentLoginMode::Browser);
        let port = start.callback_port.unwrap();
        let state = reqwest::Url::parse(&start.url)
            .unwrap()
            .query_pairs()
            .find(|(k, _)| k == "state")
            .unwrap()
            .1
            .into_owned();
        let response = browser_get(port, &format!("/callback?code=good-code&state={state}")).await;
        assert!(response.starts_with("HTTP/1.1 302"), "{response}");
        let poll = poll_until_settled(&accounts, &start.login_id).await;
        assert_eq!(poll.status, AgentLoginStatus::Done, "{:?}", poll.message);

        // The capturer got the claudeAiOauth blob, with the login's
        // profile beside it (what tells two stored logins apart)…
        let captured = lock(&captured).clone();
        assert_eq!(captured.len(), 1);
        let credential = &captured[0]["credential"];
        assert_eq!(credential["accessToken"], "access");
        assert_eq!(credential["refreshToken"], "refresh");
        assert!(credential["expiresAt"].as_i64().unwrap() > now_ms());
        assert!(
            credential["scopes"]
                .as_array()
                .is_some_and(|s| !s.is_empty())
        );
        assert!(captured[0]["profile"].is_object());
        // …and nothing landed on this device: no live credentials, no
        // identity rewrite, no slot, no account row.
        let config = config(tmp.path());
        assert!(!config.claude_creds_file().exists());
        assert!(!config.claude_config_file.exists());
        assert!(accounts.read_slots(HarnessId::ClaudeCode).is_empty());
        let snapshot = accounts.list(false).await.unwrap();
        assert!(
            !snapshot
                .accounts
                .iter()
                .any(|a| a.harness == HarnessId::ClaudeCode)
        );
    }

    #[tokio::test]
    async fn claude_capture_keeps_the_live_login_and_reports_upload_failures() {
        let tmp = tempfile::tempdir().unwrap();
        let (token_url, _server) = token_server().await;
        let accounts = loopback_accounts(tmp.path(), token_url);
        write_live_claude(tmp.path(), "acct-bob", "bob@example.com", "bob-token");
        accounts.list(false).await.unwrap();
        let live_before = std::fs::read_to_string(config(tmp.path()).claude_creds_file()).unwrap();
        let slots_before = accounts.read_slots(HarnessId::ClaudeCode).len();

        let (sink, captured) = recording_sink(Some("The vault refused that sign-in."));
        let start = accounts
            .start_capture_login(HarnessId::ClaudeCode, sink)
            .await
            .unwrap();
        let state = reqwest::Url::parse(&start.url)
            .unwrap()
            .query_pairs()
            .find(|(k, _)| k == "state")
            .unwrap()
            .1
            .into_owned();
        let page = browser_get(
            start.callback_port.unwrap(),
            &format!("/callback?code=good-code&state={state}"),
        )
        .await;
        assert!(page.starts_with("HTTP/1.1 400"), "{page}");
        assert!(page.contains("The vault refused that sign-in."), "{page}");
        let poll = poll_until_settled(&accounts, &start.login_id).await;
        assert_eq!(poll.status, AgentLoginStatus::Error);
        assert_eq!(
            poll.message.as_deref(),
            Some("The vault refused that sign-in.")
        );
        assert_eq!(lock(&captured).len(), 1);
        assert_eq!(
            std::fs::read_to_string(config(tmp.path()).claude_creds_file()).unwrap(),
            live_before,
            "the live login is never rewritten"
        );
        assert_eq!(
            accounts.read_slots(HarnessId::ClaudeCode).len(),
            slots_before
        );
    }

    /// A stand-in `codex` CLI: prints the authorize url, then writes
    /// `auth_json` into `$CODEX_HOME/auth.json` and exits.
    #[cfg(unix)]
    fn fake_codex(root: &Path, auth_json: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let script = root.join("fake-codex");
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\n\
                 echo 'Starting local login server on http://localhost:1455.' >&2\n\
                 echo 'https://auth.openai.com/oauth/authorize?response_type=code&state=s' >&2\n\
                 sleep 0.3\n\
                 printf '%s' '{auth_json}' > \"$CODEX_HOME/auth.json\"\n\
                 sleep 0.2\n"
            ),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn codex_capture_uploads_auth_json_and_shreds_the_throwaway_home() {
        let tmp = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(config(tmp.path()));
        accounts.override_cli(
            HarnessId::Codex,
            fake_codex(
                tmp.path(),
                r#"{"tokens":{"id_token":"id","access_token":"at","refresh_token":"rt","account_id":"acct"},"last_refresh":"2026-10-01T00:00:00Z"}"#,
            ),
        );
        let (sink, captured) = recording_sink(None);
        let start = accounts
            .start_capture_login(HarnessId::Codex, sink)
            .await
            .unwrap();
        assert!(
            start.url.starts_with("https://auth.openai.com/"),
            "{}",
            start.url
        );
        let poll = poll_until_settled_slowly(&accounts, &start.login_id).await;
        assert_eq!(poll.status, AgentLoginStatus::Done, "{:?}", poll.message);

        let captured = lock(&captured).clone();
        assert_eq!(captured.len(), 1);
        assert_eq!(captured[0]["tokens"]["refresh_token"], "rt");
        // The throwaway home is gone and nothing touched this device's Codex.
        assert!(no_sign_in_homes_left(tmp.path()));
        assert!(!config(tmp.path()).codex_auth_file().exists());
        assert!(accounts.read_slots(HarnessId::Codex).is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn codex_capture_refuses_an_api_key_login() {
        let tmp = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(config(tmp.path()));
        accounts.override_cli(
            HarnessId::Codex,
            fake_codex(tmp.path(), r#"{"OPENAI_API_KEY":"sk-test"}"#),
        );
        let (sink, captured) = recording_sink(None);
        let start = accounts
            .start_capture_login(HarnessId::Codex, sink)
            .await
            .unwrap();
        let poll = poll_until_settled_slowly(&accounts, &start.login_id).await;
        assert_eq!(poll.status, AgentLoginStatus::Error);
        assert!(poll.message.unwrap().contains("API key"));
        assert!(lock(&captured).is_empty(), "nothing is uploaded");
        assert!(no_sign_in_homes_left(tmp.path()));
    }

    #[tokio::test]
    async fn capture_is_offered_for_claude_and_codex_only() {
        let tmp = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(config(tmp.path()));
        let (sink, _) = recording_sink(None);
        assert!(
            accounts
                .start_capture_login(HarnessId::Grok, sink)
                .await
                .is_err()
        );
    }
}

#[cfg(test)]
mod snapshot_watch_tests {
    use super::*;

    fn write(path: &Path, contents: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }

    /// Lists publish what they found (for plugins' events), once per change.
    #[tokio::test]
    async fn a_list_publishes_its_snapshot_once_per_change() {
        let dir = tempfile::tempdir().unwrap();
        let config = AgentAccountsConfig::isolated(dir.path());
        write(
            &config.claude_config_file,
            &serde_json::json!({ "oauthAccount": { "accountUuid": "u-1", "emailAddress": "one@example.com" } }).to_string(),
        );
        write(
            &config.claude_creds_file(),
            &serde_json::json!({ "claudeAiOauth": { "accessToken": "at", "refreshToken": "rt", "expiresAt": 1 } }).to_string(),
        );
        let accounts = AgentAccounts::new(config);
        let mut watch = accounts.watch_snapshots();
        assert!(watch.borrow_and_update().is_none(), "nothing listed yet");
        let listed = accounts.list(false).await.unwrap();
        assert!(watch.has_changed().unwrap());
        assert_eq!(watch.borrow_and_update().as_ref(), Some(&listed));
        let text = serde_json::to_string(&listed).unwrap();
        assert!(!text.contains("\"at\"") && !text.contains("\"rt\""), "no credential in a snapshot: {text}");
        // (A live login is saved again at each list: not a change.)
        accounts.list(false).await.unwrap();
        assert!(!watch.has_changed().unwrap(), "the same snapshot again isn't a change");
    }
}

#[cfg(test)]
mod login_home_tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn an_antigravity_sign_in_given_a_home_looks_for_its_login_there_and_in_files_only() {
        let own = Path::new("/real/.gemini");
        // No variables: the engine's own home and Keychain.
        assert_eq!(antigravity_login_home(Some(own), true, &BTreeMap::new()), (Some(own.to_path_buf()), true));
        // A home of its own, agy told to keep its token in a file there.
        let env = BTreeMap::from([
            ("GEMINI_HOME".to_owned(), "/node/homes/antigravity/.gemini".to_owned()),
            ("SSH_CONNECTION".to_owned(), "127.0.0.1 0 127.0.0.1 0".to_owned()),
        ]);
        assert_eq!(antigravity_login_home(Some(own), true, &env), (Some(PathBuf::from("/node/homes/antigravity/.gemini")), false));
        let env = BTreeMap::from([("AGY_ACP_FORCE_FILE_STORAGE".to_owned(), "1".to_owned())]);
        assert_eq!(antigravity_login_home(None, true, &env), (None, false));
        // Empty values count as unset.
        let env = BTreeMap::from([("GEMINI_HOME".to_owned(), String::new()), ("SSH_CONNECTION".to_owned(), String::new())]);
        assert_eq!(antigravity_login_home(Some(own), true, &env), (Some(own.to_path_buf()), true));
    }

    #[tokio::test]
    async fn a_sign_in_given_variables_is_refused_for_an_agent_that_takes_none() {
        let root = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(AgentAccountsConfig::isolated(root.path()));
        let env = BTreeMap::from([("CODEX_HOME".to_owned(), "/x".to_owned())]);
        let err = accounts.start_login_in(HarnessId::Codex, None, None, &env).await.unwrap_err();
        assert!(err.to_string().contains("takes no variables"), "{err}");
    }

    #[tokio::test]
    async fn a_muse_sign_in_given_variables_needs_a_config_root_of_its_own() {
        let root = tempfile::tempdir().unwrap();
        let accounts = AgentAccounts::new(AgentAccountsConfig::isolated(root.path()));
        // Variables, but none naming where Muse keeps its login: refused,
        // never signed in at the person's own ~/.config/muse.
        let env = BTreeMap::from([("TBH_CREDENTIAL_BACKEND".to_owned(), "file".to_owned())]);
        let err = accounts.start_login_in(HarnessId::Muse, None, None, &env).await.unwrap_err();
        assert!(err.to_string().contains("XDG_CONFIG_HOME"), "{err}");
        let env = BTreeMap::from([("XDG_CONFIG_HOME".to_owned(), "relative/config".to_owned())]);
        let err = accounts.start_login_in(HarnessId::Muse, None, None, &env).await.unwrap_err();
        assert!(err.to_string().contains("absolute"), "{err}");
        // Named: the variables are taken (it fails here only for want of a
        // Muse to run), and nothing is kept in the engine's own homes.
        let env = BTreeMap::from([("XDG_CONFIG_HOME".to_owned(), root.path().join("node/homes/muse/xdg/config").to_string_lossy().into_owned())]);
        accounts.override_cli(HarnessId::Muse, root.path().join("no-muse-here"));
        let err = accounts.start_login_in(HarnessId::Muse, None, None, &env).await.unwrap_err();
        assert!(!err.to_string().contains("takes no variables"), "{err}");
        let homes = root.path().join("data/agent-accounts/muse-homes");
        assert_eq!(homes, AgentAccountsConfig::isolated(root.path()).private_root().unwrap().join("muse-homes"));
        assert!(!homes.read_dir().is_ok_and(|mut d| d.next().is_some()));
    }
}
