//! A Bitwarden (`bw`) or OpenBao (`bao`) vault opened for one approved
//! secret lease (NI-W4), and a lease's values lent to one run.
//!
//! - **The host's own steps.** Every program run here is one of this
//!   module's own vectors (`bw unlock --passwordenv BW_PASSWORD --raw`,
//!   `bao kv get -format=json -- <path>`), prepared as the host's own step
//!   in the profile's folder ([`Runner::prepare_async`], `owner_step`), its
//!   output bounded and scrubbed ([`bounded`]); never the hub's words.
//! - **Secrets in the environment alone.** The master password, a token and
//!   a session reach the program as a variable, never a word, a file or a
//!   log, and are scrubbed, in every form, from all it prints
//!   ([`Prepared::hide`]); the environment holding them is zeroed when the
//!   step ends ([`Wiping`]).
//! - **Memory only** ([`VaultSessionCache`]): an open vault's session
//!   (`BW_SESSION`, `BAO_TOKEN`) is held in this process alone for at most
//!   [`VAULT_SESSION_MOST_SECS`], zeroed when it goes; never written, never
//!   logged, never sent. An ordinary run never reads it.
//! - **Locked again at once.** A fetch takes the session out of memory
//!   before anything runs, and locks the vault (`bw lock`) once it has read
//!   its one item, whether the read worked or not ([`Relock`]).

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use pill_proto::integrations_exec::{
    env_name_ok, ephemeral_env_reserved, same_vault_server, scrub_with_forms, vault_server_check, IntegrationResult, IntegrationRunSpec, SecretString, VaultKind, EPHEMERAL_SECRETS_MOST, EPHEMERAL_SECRET_MOST_BYTES, MIN_SECRET_LEN,
    VAULT_SESSION_MOST_SECS,
};
use serde_json::Value;
use tokio::sync::OwnedMutexGuard;
use zeroize::{Zeroize, Zeroizing};

use super::local_import::wipes_of;
use super::owner_step::PROFILE_REMOVED;
use super::{bounded, refused, Ended, Prepared, Runner};

/// How long opening a vault may take, every step of it together (its server
/// set, its sign-in, its unlock and its sync): under what the hub waits for
/// an unlock, so a vault is never opened here after the hub gave up on it.
const UNLOCK_WAIT: Duration = Duration::from_secs(40);
/// How long the read of one item may take: with [`LOCK_STEP_WAIT`], under
/// what the hub waits for a fetch.
const READ_WAIT: Duration = Duration::from_secs(12);
/// How long `bw lock` may take: its session is dropped here whatever it says.
const LOCK_STEP_WAIT: Duration = Duration::from_secs(6);
/// Read of each of a step's outputs: an item's JSON.
const STEP_OUTPUT_MOST: usize = 256 * 1024;
/// The longest master password or token taken.
const CREDENTIAL_MOST: usize = 4096;
/// The longest session a vault's program may give back.
const SESSION_MOST: usize = 4096;
/// The longest item's name, id or path read.
const ITEM_MOST: usize = 1024;
/// The longest OpenBao field's name, or Bitwarden custom field's.
const FIELD_MOST: usize = 256;

/// What a fetch with no vault open says.
pub(crate) const LOCKED: &str = "the vault is locked: unlock it in Inbox first";

/// What is cleared from every vault step's environment before its own
/// variables are set: another session or token, and every switch that turns
/// TLS checks off (reserved already, cleared again here).
const CLEARED_ENV: &[&str] = &["BW_SESSION", "BW_PASSWORD", "BAO_TOKEN", "VAULT_TOKEN", "BAO_SKIP_VERIFY", "VAULT_SKIP_VERIFY"];

/// What says a vault's server could not be reached.
const UNREACHABLE: &[&str] = &["fetch failed", "econnrefused", "enotfound", "getaddrinfo", "etimedout", "certificate", "network error", "connection refused", "no such host", "dial tcp", "x509", "tls:"];

// ------------------------------------------------------------- the cache

/// One open vault: its profile, by the node's data folder, integration and
/// profile.
pub(crate) type VaultKey = (PathBuf, String, String);

/// An open vault's session, held in memory alone until its deadline.
struct Held {
    /// Which unlock it came from: a timer for an older one never closes a
    /// newer one.
    id: u64,
    session: Zeroizing<String>,
    deadline: Instant,
}

impl std::fmt::Debug for Held {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[REDACTED]")
    }
}

static HELD: OnceLock<Mutex<HashMap<VaultKey, Held>>> = OnceLock::new();
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// Open vaults' sessions (`BW_SESSION`, `BAO_TOKEN`), in this process's
/// memory alone: never written, logged or sent, each zeroed when it is
/// dropped. One past its deadline is as good as none, and is dropped the
/// moment the cache is touched.
#[derive(Debug)]
pub(crate) struct VaultSessionCache;

impl VaultSessionCache {
    fn map() -> MutexGuard<'static, HashMap<VaultKey, Held>> {
        HELD.get_or_init(Default::default).lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Every session past its deadline dropped (zeroed).
    fn sweep(map: &mut HashMap<VaultKey, Held>) {
        let now = Instant::now();
        map.retain(|_, held| held.deadline > now);
    }

    /// Holds `session` for `key` for `ttl` (at most
    /// [`VAULT_SESSION_MOST_SECS`]), over any it held: says which unlock it is.
    pub(crate) fn put(key: VaultKey, session: Zeroizing<String>, ttl: Duration) -> u64 {
        let ttl = ttl.min(Duration::from_secs(VAULT_SESSION_MOST_SECS.into()));
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let mut map = Self::map();
        Self::sweep(&mut map);
        map.insert(key, Held { id, session, deadline: Instant::now() + ttl });
        id
    }

    /// The live session of `key`, taken out of the cache: none once past
    /// its deadline.
    pub(crate) fn take(key: &VaultKey) -> Option<Zeroizing<String>> {
        let mut map = Self::map();
        Self::sweep(&mut map);
        map.remove(key).map(|held| held.session)
    }

    /// Whether `key` has a live session (for tests).
    #[cfg(all(test, unix))]
    pub(crate) fn is_live(key: &VaultKey) -> bool {
        let mut map = Self::map();
        Self::sweep(&mut map);
        map.contains_key(key)
    }

    /// `key`'s session dropped (zeroed), live or not: whether one was held.
    pub(crate) fn evict(key: &VaultKey) -> bool {
        let mut map = Self::map();
        let had = map.remove(key).is_some();
        Self::sweep(&mut map);
        had
    }

    /// `key`'s session of unlock `id` alone, taken out whatever its
    /// deadline: its own timer's, at that deadline.
    fn take_if(key: &VaultKey, id: u64) -> Option<Zeroizing<String>> {
        let mut map = Self::map();
        let taken = if map.get(key).is_some_and(|held| held.id == id) { map.remove(key).map(|held| held.session) } else { None };
        Self::sweep(&mut map);
        taken
    }
}

/// The cache's key of `run`'s profile on this machine.
pub(crate) fn key_of(runner: &Runner, run: &IntegrationRunSpec) -> VaultKey {
    (runner.data.clone(), run.integration_id.trim().to_ascii_lowercase(), run.profile.clone())
}

/// How many times a vault's profile was removed so far ([`wipes_of`]), under
/// the same name as its session's key ([`key_of`]): read as an order comes.
fn removals_of(runner: &Runner, run: &IntegrationRunSpec) -> u64 {
    let (_, integration, profile) = key_of(runner, run);
    wipes_of(runner, &integration, &profile)
}

/// The turn on a vault's profile, under the same name as its session's key
/// ([`key_of`]): held through every step that opens, reads or locks it. None
/// when the profile was removed since `removals` was read ([`removals_of`]):
/// nothing is run for it then, as preparing a step would make its folder
/// again, and what was held of it is dropped.
async fn turn_of(runner: &Runner, run: &IntegrationRunSpec, removals: u64) -> Option<OwnedMutexGuard<()>> {
    let key = key_of(runner, run);
    let turn = runner.profile_lock(&key.1, &key.2).lock_owned().await;
    if removals_of(runner, run) != removals {
        VaultSessionCache::evict(&key);
        return None;
    }
    Some(turn)
}

/// A profile removed, or its kept secrets cleared: the session of a vault
/// open for it dropped now (zeroed), never held to its deadline. Nothing is
/// run for it. Called with the profile's turn held.
pub(super) fn forget(runner: &Runner, integration: &str, profile: &str) {
    VaultSessionCache::evict(&(runner.data.clone(), integration.trim().to_ascii_lowercase(), profile.to_owned()));
}

// ------------------------------------------------------------- the steps

/// A prepared run whose environment and scrubbing (its secrets, every form
/// of them) are zeroed when it is dropped.
pub(super) struct Wiping(pub(super) Prepared);

impl std::ops::Deref for Wiping {
    type Target = Prepared;
    fn deref(&self) -> &Prepared {
        &self.0
    }
}

impl std::ops::DerefMut for Wiping {
    fn deref_mut(&mut self) -> &mut Prepared {
        &mut self.0
    }
}

impl Drop for Wiping {
    fn drop(&mut self) {
        self.0.wipe();
    }
}

/// What one step said, zeroed when it goes.
struct Said {
    exit_code: Option<i32>,
    stdout: Zeroizing<String>,
    stderr: Zeroizing<String>,
    truncated: bool,
}

impl Said {
    fn of(ended: Ended) -> Said {
        Said { exit_code: ended.exit_code, stdout: Zeroizing::new(ended.stdout), stderr: Zeroizing::new(ended.stderr), truncated: ended.truncated }
    }

    fn ok(&self) -> bool {
        self.exit_code == Some(0)
    }

    /// Both its outputs, lower case, for matching against fixed words only.
    fn text(&self) -> Zeroizing<String> {
        let mut text = Zeroizing::new(String::with_capacity(self.stderr.len() + self.stdout.len() + 1));
        text.push_str(&self.stderr);
        text.push('\n');
        text.push_str(&self.stdout);
        text.make_ascii_lowercase();
        text
    }

    fn says(&self, needles: &[&str]) -> bool {
        let text = self.text();
        needles.iter().any(|needle| text.contains(needle))
    }
}

/// JSON a vault's program printed, every string in it zeroed when it goes.
struct WipedJson(Value);

impl std::ops::Deref for WipedJson {
    type Target = Value;
    fn deref(&self) -> &Value {
        &self.0
    }
}

impl Drop for WipedJson {
    fn drop(&mut self) {
        wipe_json(&mut self.0);
    }
}

fn wipe_json(value: &mut Value) {
    match value {
        Value::String(text) => text.zeroize(),
        Value::Array(items) => items.iter_mut().for_each(wipe_json),
        Value::Object(fields) => fields.values_mut().for_each(wipe_json),
        _ => {}
    }
}

fn json_of(said: &Said) -> Option<WipedJson> {
    serde_json::from_str::<Value>(said.stdout.trim()).ok().map(WipedJson)
}

/// `run` as a vault's own step runs it: none of the hub's words, never at
/// a terminal, never held as a call from elsewhere.
fn own_run(run: &IntegrationRunSpec) -> IntegrationRunSpec {
    let mut own = run.clone();
    own.argv.clear();
    own.arg_bindings.clear();
    own.terminal = false;
    own.proxied = false;
    own
}

/// The certificate roots this machine's own `SSL_CERT_FILE` names, told to
/// `bw` where it reads them: it is a Node.js program, which reads
/// `NODE_EXTRA_CA_CERTS` alone, so a server of the member's own authority
/// could not be reached otherwise. Beside the roots it has, never in place of
/// checking. `SSL_CERT_FILE` is the host's own ([`PASSTHROUGH_ENV`]), and
/// neither is ever a manifest's, an agent's or a lease's to set
/// (`DANGEROUS_ENV`).
///
/// [`PASSTHROUGH_ENV`]: pill_proto::integrations_exec::PASSTHROUGH_ENV
pub(super) fn trust_the_hosts_roots(run: &IntegrationRunSpec, env: &mut BTreeMap<String, String>) {
    if run.program != "bw" || VaultKind::of_integration(&run.integration_id) != Some(VaultKind::Bitwarden) {
        return;
    }
    if let Some(roots) = env.get("SSL_CERT_FILE").filter(|file| std::path::Path::new(file).is_absolute()).cloned() {
        env.insert("NODE_EXTRA_CA_CERTS".into(), roots);
    }
}

/// That `run` is `kind`'s own integration and program.
fn check_kind(run: &IntegrationRunSpec, kind: VaultKind) -> Result<(), String> {
    if VaultKind::of_integration(&run.integration_id) != Some(kind) {
        return Err(format!("{} is not the {} vault", run.integration_id, kind.integration_id()));
    }
    let program = match kind {
        VaultKind::Bitwarden => "bw",
        VaultKind::OpenBao => "bao",
    };
    if run.program != program {
        return Err(format!("{}'s vault is opened with {program} alone", kind.integration_id()));
    }
    Ok(())
}

/// One of a vault's own steps: `argv` (this module's, never the hub's) run
/// once as the host's own step in the profile's folder, `env` set in its
/// environment alone (over [`CLEARED_ENV`]) and scrubbed, in every form,
/// from all it prints and any error. Ended at `until`, the deadline of all
/// it is a step of: none starts past it.
async fn step(runner: &Runner, run: &IntegrationRunSpec, until: Instant, argv: &[&str], env: &[(&str, &str)]) -> Result<Said, String> {
    let late = || format!("{} did not answer in time", run.program);
    let words: Vec<String> = argv.iter().map(|word| (*word).to_owned()).collect();
    let mut prepared = Wiping(runner.prepare_async(run, &words, true, false).await?);
    for name in CLEARED_ENV {
        prepared.env.remove(*name);
    }
    if run.program == "bw" {
        // Never a prompt: a step that needs one fails instead.
        prepared.env.insert("BW_NOINTERACTION".into(), "true".into());
    }
    for (name, value) in env {
        prepared.env.insert((*name).to_owned(), (*value).to_owned());
        prepared.hide(value);
    }
    let left = until.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err(late());
    }
    let ended = bounded(&prepared, left, STEP_OUTPUT_MOST, false).await.map_err(|why| scrub_with_forms(&why, &prepared.secret_forms))?;
    let timed_out = ended.timed_out;
    let said = Said::of(ended);
    if timed_out {
        return Err(late());
    }
    Ok(said)
}

/// A session a vault's program gave back: one word, not too long.
fn session_ok(session: &str) -> bool {
    !session.is_empty() && session.len() <= SESSION_MOST && !session.chars().any(|c| c.is_whitespace() || c.is_control())
}

// ------------------------------------------------------------- the ops

/// [`pill_proto::integrations_exec::IntegrationOp::VaultUnlock`]: the vault
/// opened with `credential` in its program's environment alone, its session
/// held in memory for `ttl_secs` (1 to [`VAULT_SESSION_MOST_SECS`]).
pub(super) async fn unlock(runner: &Runner, run: &IntegrationRunSpec, kind: VaultKind, credential: SecretString, ttl_secs: u32, server: Option<&str>) -> IntegrationResult {
    if let Err(why) = check_kind(run, kind) {
        return refused(&why);
    }
    if credential.is_empty() || credential.len() > CREDENTIAL_MOST || credential.expose().contains('\0') {
        return refused("that credential is empty, too long or holds a NUL byte");
    }
    let ttl = ttl_secs.clamp(1, VAULT_SESSION_MOST_SECS);
    let run = own_run(run);
    // Read before its turn is waited for: a profile removed meanwhile is
    // given no credential, and its folder is never made again.
    let removals = removals_of(runner, &run);
    let Some(_turn) = turn_of(runner, &run, removals).await else { return refused(PROFILE_REMOVED) };
    let key = key_of(runner, &run);
    // A new unlock replaces whatever was open.
    VaultSessionCache::evict(&key);
    let until = Instant::now() + UNLOCK_WAIT;
    let opened = match kind {
        VaultKind::Bitwarden => bw_unlock(runner, &run, until, credential.expose(), server, ttl).await,
        VaultKind::OpenBao => bao_unlock(runner, &run, until, credential.expose(), ttl).await,
    };
    drop(credential);
    match opened {
        Ok((session, ttl)) => {
            let id = VaultSessionCache::put(key.clone(), session, Duration::from_secs(ttl.into()));
            expire_later(runner, &run, kind, key, id, ttl, removals);
            IntegrationResult::VaultUnlocked { expires_in_secs: ttl }
        }
        Err(why) => refused(&runner.redact(&why)),
    }
}

/// [`pill_proto::integrations_exec::IntegrationOp::VaultFetchItem`]: one
/// item read with the session taken out of memory first, the vault locked
/// again after, whether the read worked or not.
pub(super) async fn fetch(runner: &Runner, run: &IntegrationRunSpec, kind: VaultKind, item_name: &str, item_ref: Option<&str>) -> IntegrationResult {
    if let Err(why) = check_kind(run, kind) {
        return refused(&why);
    }
    let run = own_run(run);
    let removals = removals_of(runner, &run);
    let Some(turn) = turn_of(runner, &run, removals).await else { return refused(PROFILE_REMOVED) };
    let key = key_of(runner, &run);
    // Out of the cache before anything runs: nothing reads it again.
    let Some(session) = VaultSessionCache::take(&key) else { return refused(LOCKED) };
    let relock = Relock { runner: runner.clone(), run: run.clone(), kind, session: Some(session), turn: Some(turn) };
    let until = Instant::now() + READ_WAIT;
    let read = match fetch_target(kind, item_name, item_ref) {
        Err(why) => Err(why),
        Ok(target) => match kind {
            VaultKind::Bitwarden => bw_fetch(runner, &run, until, relock.session(), &target).await,
            VaultKind::OpenBao => bao_fetch(runner, &run, until, relock.session(), &target).await,
        },
    };
    relock.finish().await;
    match read {
        Ok(value) if value.len() > EPHEMERAL_SECRET_MOST_BYTES => refused("that item's value is too long to lend"),
        Ok(value) => IntegrationResult::VaultItem { value },
        Err(why) => refused(&runner.redact(&why)),
    }
}

/// [`pill_proto::integrations_exec::IntegrationOp::VaultLock`]: the session
/// dropped from memory (zeroed) and, for Bitwarden, `bw lock` run, best
/// effort. With no session held and no folder of the profile's here (it was
/// removed, or never opened) there is nothing to lock: nothing is run, as
/// preparing it would make the folder again.
pub(super) async fn lock(runner: &Runner, run: &IntegrationRunSpec, kind: VaultKind) -> IntegrationResult {
    if let Err(why) = check_kind(run, kind) {
        return refused(&why);
    }
    let run = own_run(run);
    let removals = removals_of(runner, &run);
    let Some(_turn) = turn_of(runner, &run, removals).await else { return refused(PROFILE_REMOVED) };
    let key = key_of(runner, &run);
    let session = VaultSessionCache::take(&key);
    VaultSessionCache::evict(&key);
    if kind == VaultKind::Bitwarden && (session.is_some() || has_folder(runner, &run).await) {
        bw_lock(runner, &run, session.as_deref().map(String::as_str)).await;
    }
    drop(session);
    IntegrationResult::VaultLocked
}

/// Whether the run's profile has its folder on this machine.
async fn has_folder(runner: &Runner, run: &IntegrationRunSpec) -> bool {
    let Ok(folder) = runner.profile_dir(&run.integration_id, &run.profile) else { return false };
    tokio::fs::symlink_metadata(folder).await.is_ok()
}

/// A fetch's session, held until the vault is locked again: [`Relock::finish`]
/// locks it; dropped without that (the order called off, a panic), it is
/// zeroed and `bw lock` still runs, on its own task. The profile's turn is
/// its own, let go only once that lock ended, so a new unlock of the same
/// profile never opens a vault this one then locks.
struct Relock {
    runner: Runner,
    run: IntegrationRunSpec,
    kind: VaultKind,
    session: Option<Zeroizing<String>>,
    turn: Option<OwnedMutexGuard<()>>,
}

impl Relock {
    fn session(&self) -> &str {
        self.session.as_deref().map(String::as_str).unwrap_or_default()
    }

    async fn finish(mut self) {
        if self.kind == VaultKind::Bitwarden {
            // Read, not taken: called off halfway, the drop locks it still.
            bw_lock(&self.runner, &self.run, self.session.as_deref().map(String::as_str)).await;
        }
        drop(self.session.take());
        drop(self.turn.take());
    }
}

impl Drop for Relock {
    fn drop(&mut self) {
        let Some(session) = self.session.take() else { return };
        let turn = self.turn.take();
        if self.kind != VaultKind::Bitwarden {
            return;
        }
        let Ok(handle) = tokio::runtime::Handle::try_current() else { return };
        let (runner, run) = (self.runner.clone(), self.run.clone());
        handle.spawn(async move {
            bw_lock(&runner, &run, Some(session.as_str())).await;
            drop(session);
            drop(turn);
        });
    }
}

/// At an unlock's deadline: its session, if still held, dropped and the
/// vault locked (`bw lock`). Nothing is run for a profile removed since
/// `removals` was read, as the unlock came.
fn expire_later(runner: &Runner, run: &IntegrationRunSpec, kind: VaultKind, key: VaultKey, id: u64, ttl: u32, removals: u64) {
    let Ok(handle) = tokio::runtime::Handle::try_current() else { return };
    let (runner, run) = (runner.clone(), run.clone());
    handle.spawn(async move {
        tokio::time::sleep(Duration::from_secs(ttl.into())).await;
        let Some(_turn) = turn_of(&runner, &run, removals).await else { return };
        let Some(session) = VaultSessionCache::take_if(&key, id) else { return };
        if kind == VaultKind::Bitwarden {
            bw_lock(&runner, &run, Some(session.as_str())).await;
        }
        drop(session);
    });
}

// ------------------------------------------------------------- Bitwarden

/// A Bitwarden server's address as the profile may set it: the check the
/// hub makes before it sends one ([`vault_server_check`]), and read whole as
/// a URL here, with no login, query or fragment.
fn server_check(server: &str) -> Result<String, String> {
    const BAD: &str = "that is not a Bitwarden server's https:// address";
    vault_server_check(server)?;
    let url = reqwest::Url::parse(server).map_err(|_| BAD.to_owned())?;
    if url.scheme() != "https" || url.host_str().is_none_or(str::is_empty) || !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err(BAD.into());
    }
    Ok(server.to_owned())
}

/// `bw status`: the server the profile is set to and whether it is signed
/// in; neither, where it does not say.
async fn bw_status(runner: &Runner, run: &IntegrationRunSpec, until: Instant) -> (Option<String>, Option<String>) {
    let Ok(said) = step(runner, run, until, &["status"], &[]).await else { return (None, None) };
    if !said.ok() {
        return (None, None);
    }
    let Some(json) = json_of(&said) else { return (None, None) };
    let text = |field: &str| json.get(field).and_then(Value::as_str).map(str::to_owned);
    (text("serverUrl"), text("status"))
}

/// The profile's server set where one is named (and not set already),
/// signed in with its API key where it is not, then unlocked with the
/// master password in `BW_PASSWORD` alone: the session `--raw` printed. Then
/// `bw sync`, as `bw` reads its own local copy: without it an item changed
/// elsewhere is lent as it was, and a new one is not found. A sync that
/// fails opens nothing: the vault is locked again. All within `until`.
async fn bw_unlock(runner: &Runner, run: &IntegrationRunSpec, until: Instant, password: &str, server: Option<&str>, ttl: u32) -> Result<(Zeroizing<String>, u32), String> {
    let server = match server.map(str::trim).filter(|said| !said.is_empty()) {
        Some(server) => Some(server_check(server)?),
        None => None,
    };
    let (server_now, status) = bw_status(runner, run, until).await;
    if let Some(server) = &server
        && !server_now.as_deref().is_some_and(|now| same_vault_server(now, server))
    {
        let said = step(runner, run, until, &["config", "server", server.as_str()], &[]).await?;
        if !said.ok() {
            return Err("Bitwarden's server could not be set for this profile: sign it out in Settings, then try again".into());
        }
    }
    if status.as_deref() == Some("unauthenticated") {
        let said = step(runner, run, until, &["login", "--apikey"], &[]).await?;
        if !said.ok() {
            return Err(if said.says(UNREACHABLE) { "Bitwarden's server could not be reached".into() } else { "Bitwarden did not sign in: check the profile's API key in Settings".into() });
        }
    }
    let said = step(runner, run, until, &["unlock", "--passwordenv", "BW_PASSWORD", "--raw"], &[("BW_PASSWORD", password)]).await?;
    let session = said.stdout.trim();
    if !said.ok() || !session_ok(session) {
        return Err(if said.says(&["not logged in", "you are not logged in"]) {
            "Bitwarden is not signed in on this profile: sign in from Settings first".into()
        } else if said.says(UNREACHABLE) {
            "Bitwarden's server could not be reached".into()
        } else {
            "Bitwarden did not unlock: check the master password".into()
        });
    }
    let session = Zeroizing::new(session.to_owned());
    let synced = step(runner, run, until, &["sync"], &[("BW_SESSION", session.as_str())]).await;
    if !synced.as_ref().is_ok_and(Said::ok) {
        bw_lock(runner, run, Some(session.as_str())).await;
        return Err(match synced {
            Ok(said) if said.says(UNREACHABLE) => "Bitwarden's server could not be reached, so its vault was locked again".into(),
            Ok(_) => "Bitwarden could not sync its vault, so it was locked again: try again".into(),
            Err(why) => format!("{why} (its vault was locked again)"),
        });
    }
    Ok((session, ttl))
}

/// `bw lock`, `BW_SESSION` in its environment where there is one: best
/// effort, what it says never read.
async fn bw_lock(runner: &Runner, run: &IntegrationRunSpec, session: Option<&str>) {
    let env: Vec<(&str, &str)> = session.map(|session| ("BW_SESSION", session)).into_iter().collect();
    if step(runner, run, Instant::now() + LOCK_STEP_WAIT, &["lock"], &env).await.is_err() {
        tracing::debug!(integration = %run.integration_id, "bw lock did not run; its session was dropped all the same");
    }
}

/// Which part of a Bitwarden item is read.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Selector {
    Password,
    Username,
    Totp,
    Notes,
    Field(String),
}

impl Selector {
    /// A part by its word, spaces around it and its case aside; a field keeps
    /// its own name's case.
    fn of(word: &str) -> Result<Selector, String> {
        const BAD: &str = "that is not a part of an item this machine reads: #password, #username, #totp, #notes or #field:<name>";
        let word = word.trim();
        if let Some(name) = Selector::field(word) {
            if name.is_empty() || name.len() > FIELD_MOST || name.chars().any(char::is_control) {
                return Err(BAD.into());
            }
            return Ok(Selector::Field(name.to_owned()));
        }
        match word.to_ascii_lowercase().as_str() {
            "password" => Ok(Selector::Password),
            "username" => Ok(Selector::Username),
            "totp" => Ok(Selector::Totp),
            "notes" => Ok(Selector::Notes),
            _ => Err(BAD.into()),
        }
    }

    /// The name after `field:`, where the word asks for a field.
    fn field(word: &str) -> Option<&str> {
        word.split_once(':').filter(|(head, _)| head.trim_end().eq_ignore_ascii_case("field")).map(|(_, name)| name.trim())
    }

    /// Refuses a name that asks for a part of its item in words this machine
    /// would not read as one: after any `#`, or a sign that looks like one,
    /// its first word is a part's but the whole is no part (`GitHub#totp
    /// code`, `GitHub#totp#`, `GitHub＃totp`). Read as a name alone it would
    /// lend the password in place of what it says. Any other `#` is only in
    /// the name (`C# deploy key`).
    fn misnamed(name: &str) -> Result<(), String> {
        const LOOK_ALIKES: &[char] = &['\u{ff03}', '\u{fe5f}', '\u{266f}'];
        for (at, sign) in name.char_indices().filter(|(_, c)| *c == '#' || LOOK_ALIKES.contains(c)) {
            let rest = &name[at + sign.len_utf8()..];
            let first: String = rest.chars().skip_while(|c| !c.is_alphanumeric()).take_while(|c| c.is_alphanumeric()).collect();
            let part = ["password", "username", "totp", "notes", "field"].iter().any(|word| first.eq_ignore_ascii_case(word));
            if part && (sign != '#' || Selector::of(rest).is_err()) {
                return Err("that name asks for a part of its item in a way this machine does not read: end it with #password, #username, #totp, #notes or #field:<name>. Where that is the item's own name, give the item's id as `item_name`".into());
            }
        }
        Ok(())
    }

    fn word(&self) -> String {
        match self {
            Selector::Password => "password".into(),
            Selector::Username => "username".into(),
            Selector::Totp => "TOTP".into(),
            Selector::Notes => "notes".into(),
            Selector::Field(name) => format!("field named {name}"),
        }
    }
}

/// An item's name or id and the part of it read: `<item>[#<selector>]`,
/// `#password` when none is named.
fn bw_target(target: &str) -> Result<(String, Selector), String> {
    let target = target.trim();
    let (item, selector) = match target.rsplit_once('#') {
        Some((item, word)) => (item.trim(), Selector::of(word.trim())?),
        None => (target, Selector::Password),
    };
    if item.is_empty() || item.len() > ITEM_MOST || item.starts_with('-') || item.chars().any(char::is_control) {
        return Err("that is not a vault item's name or id".into());
    }
    Ok((item.to_owned(), selector))
}

/// What a fetch reads: the item's own id or path where the lease gives one
/// (`item_ref`), else its name. The part of it the name asks for
/// (`#username`, `#totp`, `#field:<name>`, a secret's `#<key>`) holds for the
/// id too, unless the id names its own. For Bitwarden any one word after the
/// last `#` asks for a part, as does `field:`, whatever its case: one that is
/// no part is refused, never read as the password instead. So is a part
/// with more after it, or asked for with a sign that only looks like a `#`
/// ([`Selector::misnamed`]). Any other `#` with more words after it, or none,
/// is only in the item's name (`C# deploy key`) and asks for nothing.
fn fetch_target(kind: VaultKind, item_name: &str, item_ref: Option<&str>) -> Result<Zeroizing<String>, String> {
    if kind == VaultKind::Bitwarden {
        Selector::misnamed(item_name)?;
    }
    let Some(id) = item_ref.map(str::trim).filter(|said| !said.is_empty()) else { return Ok(Zeroizing::new(item_name.to_owned())) };
    if id.contains('#') {
        return Ok(Zeroizing::new(id.to_owned()));
    }
    let part = match kind {
        VaultKind::Bitwarden => match item_name.rsplit_once('#').map(|(_, word)| word.trim()) {
            Some(word) if !word.is_empty() && (!word.contains(char::is_whitespace) || Selector::field(word).is_some()) => {
                Selector::of(word)?;
                Some(word)
            }
            _ => None,
        },
        VaultKind::OpenBao => item_name.trim().split_once('#').map(|(_, key)| key),
    };
    Ok(Zeroizing::new(part.map_or_else(|| id.to_owned(), |part| format!("{id}#{part}"))))
}

/// What a failed `bw get` says, in fixed words.
fn bw_read_refusal(said: &Said) -> String {
    if said.says(&["no totp"]) {
        "that item has no TOTP".into()
    } else if said.says(&["more than one result"]) {
        "more than one item matches that name: use its id".into()
    } else if said.says(&["not found"]) {
        "that item was not found in the vault".into()
    } else if said.says(&["vault is locked", "session key is invalid", "not logged in"]) {
        LOCKED.into()
    } else if said.says(UNREACHABLE) {
        "Bitwarden's server could not be reached".into()
    } else {
        "Bitwarden could not read that item".into()
    }
}

/// One part of one item: `bw get totp -- <item>`, else `bw get item --
/// <item>` and the part read from its JSON. Never `export`, never `list`.
async fn bw_fetch(runner: &Runner, run: &IntegrationRunSpec, until: Instant, session: &str, target: &str) -> Result<SecretString, String> {
    let (item, selector) = bw_target(target)?;
    let env = [("BW_SESSION", session)];
    if selector == Selector::Totp {
        let said = step(runner, run, until, &["get", "totp", "--", item.as_str()], &env).await?;
        if !said.ok() {
            return Err(bw_read_refusal(&said));
        }
        return value_of(said.stdout.trim(), &selector);
    }
    let said = step(runner, run, until, &["get", "item", "--", item.as_str()], &env).await?;
    if !said.ok() {
        return Err(bw_read_refusal(&said));
    }
    if said.truncated {
        return Err("that item is too large to read".into());
    }
    let json = json_of(&said).ok_or("Bitwarden's answer could not be read")?;
    if json.get("deletedDate").is_some_and(|deleted| !deleted.is_null()) {
        return Err("that item is in the trash".into());
    }
    let text = match &selector {
        Selector::Password => json.pointer("/login/password").and_then(Value::as_str),
        Selector::Username => json.pointer("/login/username").and_then(Value::as_str),
        Selector::Notes => json.get("notes").and_then(Value::as_str),
        Selector::Field(name) => json
            .get("fields")
            .and_then(Value::as_array)
            .and_then(|fields| fields.iter().find(|field| field.get("name").and_then(Value::as_str) == Some(name.as_str())))
            .and_then(|field| field.get("value"))
            .and_then(Value::as_str),
        Selector::Totp => None,
    };
    value_of(text.unwrap_or_default(), &selector)
}

fn value_of(text: &str, selector: &Selector) -> Result<SecretString, String> {
    if text.is_empty() {
        return Err(format!("that item has no {}", selector.word()));
    }
    Ok(SecretString::new(text))
}

// ------------------------------------------------------------- OpenBao

/// `bao token lookup -format=json` with the token in `BAO_TOKEN` alone
/// (never `bao login`, which writes `~/.vault-token`): held for `ttl`, or
/// the token's own life where that is shorter.
async fn bao_unlock(runner: &Runner, run: &IntegrationRunSpec, until: Instant, token: &str, ttl: u32) -> Result<(Zeroizing<String>, u32), String> {
    if !session_ok(token) {
        return Err("that is not an OpenBao token".into());
    }
    let said = step(runner, run, until, &["token", "lookup", "-format=json"], &[("BAO_TOKEN", token)]).await?;
    if !said.ok() {
        return Err(if said.says(UNREACHABLE) { "OpenBao's server could not be reached: check the profile's address".into() } else { "OpenBao did not accept that token".into() });
    }
    let lives = json_of(&said).and_then(|json| json.pointer("/data/ttl").and_then(Value::as_u64)).filter(|secs| *secs > 0);
    let ttl = match lives {
        Some(secs) => ttl.min(u32::try_from(secs).unwrap_or(u32::MAX)),
        None => ttl,
    };
    Ok((Zeroizing::new(token.to_owned()), ttl))
}

/// A secret's path and the field read: `<path>[#<key>]`.
fn bao_target(target: &str) -> Result<(String, Option<String>), String> {
    let target = target.trim();
    let (path, key) = match target.split_once('#') {
        Some((path, key)) => (path, Some(key)),
        None => (target, None),
    };
    if path.is_empty() || path.len() > ITEM_MOST || path.starts_with('-') || path.starts_with('/') || path.split('/').any(|part| part == "..") || path.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("that is not an OpenBao secret's path".into());
    }
    if let Some(key) = key
        && (key.is_empty() || key.len() > FIELD_MOST || key.chars().any(char::is_control))
    {
        return Err("that is not a field of an OpenBao secret".into());
    }
    Ok((path.to_owned(), key.map(str::to_owned)))
}

/// `bao kv get -format=json -- <path>`, `BAO_TOKEN` in its environment alone.
async fn bao_fetch(runner: &Runner, run: &IntegrationRunSpec, until: Instant, token: &str, target: &str) -> Result<SecretString, String> {
    let (path, key) = bao_target(target)?;
    let said = step(runner, run, until, &["kv", "get", "-format=json", "--", path.as_str()], &[("BAO_TOKEN", token)]).await?;
    if !said.ok() {
        return Err(if said.says(&["permission denied"]) {
            "that token may not read that path".into()
        } else if said.says(&["no value found"]) {
            "nothing is kept at that path".into()
        } else if said.says(UNREACHABLE) {
            "OpenBao's server could not be reached: check the profile's address".into()
        } else {
            "OpenBao could not read that secret".into()
        });
    }
    if said.truncated {
        return Err("that secret is too large to read".into());
    }
    let json = json_of(&said).ok_or("OpenBao's answer could not be read")?;
    kv_value(&json, key.as_deref())
}

/// The field read from `bao kv get`'s JSON: KV v2's `data.data`, known by
/// the `data.metadata` beside it (a KV v1 secret may have a field named
/// `data`), else KV v1's `data`; `key` where named, else the one field there is, else
/// `value`. Text, a number or a true or false alone.
fn kv_value(json: &Value, key: Option<&str>) -> Result<SecretString, String> {
    const UNREAD: &str = "OpenBao's answer could not be read";
    let data = json.get("data").ok_or(UNREAD)?;
    let fields = match data.get("data").and_then(Value::as_object) {
        Some(v2) if data.get("metadata").is_some_and(Value::is_object) => v2,
        _ => data.as_object().ok_or(UNREAD)?,
    };
    let value = match key {
        Some(key) => fields.get(key).ok_or_else(|| format!("that secret has no {key}"))?,
        None if fields.len() == 1 => fields.values().next().ok_or("that secret has no value")?,
        None => fields.get("value").ok_or("that secret has several fields: name one with #<key>")?,
    };
    let text = match value {
        Value::String(text) => Zeroizing::new(text.clone()),
        Value::Number(number) => Zeroizing::new(number.to_string()),
        Value::Bool(flag) => Zeroizing::new(flag.to_string()),
        _ => return Err("that field is not text".into()),
    };
    if text.is_empty() {
        return Err(format!("that secret has no {}", key.unwrap_or("value")));
    }
    Ok(SecretString::new(text.as_str()))
}

// ------------------------------------------------------------- ephemeral secrets

/// An `Exec`'s leased values held to their bounds before anything is
/// prepared: at most [`EPHEMERAL_SECRETS_MOST`], each in a variable of its
/// own that nothing else sets, each a text of [`MIN_SECRET_LEN`] to
/// [`EPHEMERAL_SECRET_MOST_BYTES`] bytes in none of the run's words. A
/// reason names the variable alone.
pub(super) fn ephemeral_check(run: &IntegrationRunSpec, leased: &BTreeMap<String, SecretString>) -> Result<(), String> {
    if leased.is_empty() {
        return Ok(());
    }
    if leased.len() > EPHEMERAL_SECRETS_MOST {
        return Err(format!("{} leased secrets: at most {EPHEMERAL_SECRETS_MOST} for one run", leased.len()));
    }
    for (name, value) in leased {
        if !env_name_ok(name) || ephemeral_env_reserved(run, name) {
            return Err(format!("{name} cannot carry a leased secret"));
        }
        if value.is_empty() || value.len() > EPHEMERAL_SECRET_MOST_BYTES || value.expose().contains('\0') {
            return Err(format!("{name}'s leased value is empty, longer than {EPHEMERAL_SECRET_MOST_BYTES} bytes or holds a NUL byte"));
        }
        if value.len() < MIN_SECRET_LEN {
            return Err(format!("{name}'s leased value is shorter than {MIN_SECRET_LEN} bytes: too short to keep out of what the run prints"));
        }
        if run.argv.iter().chain(&run.fixed_args).chain(&run.prefix_args).any(|word| word.contains(value.expose())) {
            return Err(format!("an argument holds {name}'s leased value: it reaches the program in its environment alone"));
        }
    }
    Ok(())
}

/// The leased values put in a prepared run's environment alone, and
/// scrubbed, in every form, from all it prints: never over a variable it
/// sets already, never in any of its words.
pub(super) fn ephemeral_inject(prepared: &mut Prepared, leased: &BTreeMap<String, SecretString>) -> Result<(), String> {
    for (name, value) in leased {
        if prepared.env.contains_key(name) {
            return Err(format!("{name} cannot carry a leased secret: this run sets it already"));
        }
        if prepared.args.iter().any(|word| word.contains(value.expose())) {
            return Err(format!("an argument holds {name}'s leased value: it reaches the program in its environment alone"));
        }
    }
    for (name, value) in leased {
        prepared.env.insert(name.clone(), value.expose().to_owned());
        prepared.hide(value.expose());
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use pill_proto::integrations_exec::IntegrationOp;
    use std::ffi::OsString;
    use std::path::Path;

    const PASSWORD: &str = "correct-horse-battery";
    const SESSION: &str = "SESSIONKEY0123456789abc";
    const TOKEN: &str = "s.goodtoken1234567";

    const FAKE_BW: &str = r#"#!/bin/sh
printf '%s|%s\n' "$*" "${BW_SESSION:+session}" >> '@LOG@'
case "$1" in
  status) echo '{"serverUrl":null,"status":"locked"}' ;;
  config) [ "$2" = server ] || exit 9; echo 'Saved setting config.' ;;
  login) exit 0 ;;
  unlock)
    [ "$2" = --passwordenv ] && [ "$3" = BW_PASSWORD ] && [ "$4" = --raw ] || exit 8
    if [ "$BW_PASSWORD" != 'correct-horse-battery' ]; then echo 'Invalid master password.' >&2; exit 1; fi
    printf '%s' 'SESSIONKEY0123456789abc'
    ;;
  sync)
    [ "$BW_SESSION" = 'SESSIONKEY0123456789abc' ] || exit 1
    if [ -e '@LOG@.nosync' ]; then echo 'Syncing failed.' >&2; exit 1; fi
    echo 'Syncing complete.' ;;
  get)
    if [ "$BW_SESSION" != 'SESSIONKEY0123456789abc' ]; then echo 'Vault is locked.' >&2; exit 1; fi
    [ "$3" = -- ] || exit 7
    case "$2" in
      totp) echo 654321 ;;
      item)
        case "$4" in
          github|i1) echo '{"id":"i1","name":"github","notes":"note-text-here","login":{"username":"octocat-user","password":"pa55-w0rd-value"},"fields":[{"name":"api","value":"field-api-value"},{"name":"pin","value":null}]}' ;;
          *) echo 'Not found.' >&2; exit 1 ;;
        esac ;;
      *) exit 6 ;;
    esac ;;
  lock)
    [ -n "$BW_SESSION" ] || exit 1
    if [ -e '@LOG@.slowlock' ]; then sleep 1; echo 'locked' >> '@LOG@'; fi
    echo 'Your vault is locked.' ;;
  envcheck) echo "session=${BW_SESSION:-none}" ;;
  *) exit 3 ;;
esac
"#;

    const FAKE_BAO: &str = r#"#!/bin/sh
printf '%s|%s\n' "$*" "${BAO_TOKEN:+token}" >> '@LOG@'
printf '%s\n' "$HOME" >> '@LOG@.homes'
[ -z "$BAO_SKIP_VERIFY$VAULT_SKIP_VERIFY" ] || exit 6
case "$1" in
  token)
    if [ "$BAO_TOKEN" != 's.goodtoken1234567' ]; then echo 'Error: permission denied' >&2; exit 2; fi
    echo '{"data":{"ttl":0}}' ;;
  kv)
    [ "$BAO_TOKEN" = 's.goodtoken1234567' ] || exit 2
    [ "$2" = get ] && [ "$3" = -format=json ] && [ "$4" = -- ] || exit 5
    case "$5" in
      secret/v2) echo '{"data":{"data":{"value":"v2-value-xyz","other":"o2-value"},"metadata":{"version":1}}}' ;;
      secret/v2one) echo '{"data":{"data":{"password":"only-one-pass"},"metadata":{"version":3}}}' ;;
      kv/v1) echo '{"data":{"user":"admin-user","pass":"v1-pass-value"}}' ;;
      kv/v1data) echo '{"data":{"data":{"inner":"not-this-one"},"pass":"v1-beside-data"}}' ;;
      kv/num) echo '{"data":{"port":5432}}' ;;
      *) echo "No value found at $5" >&2; exit 2 ;;
    esac ;;
  home) echo "home=$HOME token=${BAO_TOKEN:-none} kept=$(cat "$HOME/.vault-token" 2>/dev/null || echo none)" ;;
  *) exit 3 ;;
esac
"#;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-vault-{name}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(dir).unwrap()
    }

    /// A runner whose own installs hold `program`, a script that logs
    /// its words to `<dir>/calls.log` (outside the node's data).
    fn runner(dir: &Path, program: &str, script: &str) -> (Runner, PathBuf) {
        let runner = Runner { data: dir.join("data"), path: OsString::from("/usr/bin:/bin"), clipboard: super::super::Clipboard::Unavailable, mcp: None };
        std::fs::create_dir_all(runner.bin()).unwrap();
        let log = dir.join("calls.log");
        let file = runner.bin().join(program);
        crate::test_files::write_executable(&file, script.replace("@LOG@", log.to_str().unwrap()));
        (runner, log)
    }

    /// As the hub plans it: OpenBao's manifest asks for a `HOME` of the
    /// profile's own (`profiles.isolate_home`).
    fn spec(integration: &str, program: &str) -> IntegrationRunSpec {
        IntegrationRunSpec { integration_id: integration.into(), profile: "work".into(), program: program.into(), isolate_home: integration == "openbao", ..IntegrationRunSpec::default() }
    }

    fn calls(log: &Path) -> Vec<String> {
        std::fs::read_to_string(log).unwrap_or_default().lines().map(str::to_owned).collect()
    }

    /// Whether any file under `dir` holds `needle`.
    fn files_hold(dir: &Path, needle: &str) -> bool {
        let Ok(entries) = std::fs::read_dir(dir) else { return false };
        entries.flatten().any(|entry| {
            let path = entry.path();
            match std::fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_dir() => files_hold(&path, needle),
                Ok(meta) if meta.is_file() => std::fs::read(&path).is_ok_and(|bytes| bytes.windows(needle.len()).any(|window| window == needle.as_bytes())),
                _ => false,
            }
        })
    }

    async fn unlock_bw(runner: &Runner, password: &str, server: Option<&str>, ttl_secs: u32) -> IntegrationResult {
        runner.answer(IntegrationOp::VaultUnlock { run: spec("bitwarden", "bw"), vault_kind: VaultKind::Bitwarden, credential: SecretString::new(password), ttl_secs, server: server.map(str::to_owned) }).await
    }

    async fn unlock_bao(runner: &Runner, token: &str) -> IntegrationResult {
        runner.answer(IntegrationOp::VaultUnlock { run: spec("openbao", "bao"), vault_kind: VaultKind::OpenBao, credential: SecretString::new(token), ttl_secs: 120, server: None }).await
    }

    async fn fetch_of(runner: &Runner, integration: &str, program: &str, kind: VaultKind, name: &str) -> IntegrationResult {
        runner.answer(IntegrationOp::VaultFetchItem { run: spec(integration, program), vault_kind: kind, item_name: name.into(), item_ref: None }).await
    }

    fn unlocked(result: IntegrationResult) -> u32 {
        match result {
            IntegrationResult::VaultUnlocked { expires_in_secs } => expires_in_secs,
            other => panic!("not unlocked: {other:?}"),
        }
    }

    fn item(result: IntegrationResult) -> String {
        match result {
            IntegrationResult::VaultItem { value } => value.expose().to_owned(),
            other => panic!("no item: {other:?}"),
        }
    }

    fn refusal(result: IntegrationResult) -> String {
        match result {
            IntegrationResult::Refused { reason } => reason,
            other => panic!("not refused: {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_custom_server_is_set_before_the_unlock_and_the_password_goes_by_env_alone() {
        let dir = scratch("bw-server");
        let (runner, log) = runner(&dir, "bw", FAKE_BW);
        let key = key_of(&runner, &spec("bitwarden", "bw"));
        assert_eq!(unlocked(unlock_bw(&runner, PASSWORD, Some("https://vault.example.eu"), 120).await), 120);
        let said = calls(&log);
        let config = said.iter().position(|line| line.starts_with("config server https://vault.example.eu|")).unwrap_or_else(|| panic!("{said:?}"));
        let unlock = said.iter().position(|line| line == "unlock --passwordenv BW_PASSWORD --raw|").unwrap_or_else(|| panic!("{said:?}"));
        assert!(config < unlock, "{said:?}");
        // Synced with its session right after: an item changed elsewhere is
        // never lent as it was (F6).
        assert_eq!(said.get(unlock + 1).map(String::as_str), Some("sync|session"), "{said:?}");
        assert!(!std::fs::read_to_string(&log).unwrap().contains(PASSWORD), "the password is never a word");
        assert!(VaultSessionCache::is_live(&key));
        // Nothing secret on disk: the profile's folder, the runs' folders.
        let integrations = runner.data.join(super::super::DIR);
        for needle in [PASSWORD, SESSION] {
            assert!(!files_hold(&integrations.join(super::super::PROFILES), needle), "{needle} on disk");
            assert!(!files_hold(&integrations.join(super::super::RUNS), needle), "{needle} on disk");
        }
        // Held at most VAULT_SESSION_MOST_SECS.
        assert_eq!(unlocked(unlock_bw(&runner, PASSWORD, None, 10_000).await), VAULT_SESSION_MOST_SECS);
        assert!(VaultSessionCache::evict(&key));
        assert!(!VaultSessionCache::is_live(&key));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_bad_server_or_password_is_refused_and_nothing_is_held() {
        let dir = scratch("bw-bad");
        let (runner, log) = runner(&dir, "bw", FAKE_BW);
        let key = key_of(&runner, &spec("bitwarden", "bw"));
        for server in ["http://vault.example.eu", "-https://vault.example.eu", "https://vault example.eu", "https://user:pw@vault.example.eu", "vault.example.eu", "https://vault.example.eu/?x=1"] {
            let reason = refusal(unlock_bw(&runner, PASSWORD, Some(server), 60).await);
            assert!(reason.contains("not a Bitwarden server"), "{server}: {reason}");
            assert!(!reason.contains(PASSWORD));
        }
        assert!(calls(&log).is_empty(), "nothing ran for a bad server: {:?}", calls(&log));
        let reason = refusal(unlock_bw(&runner, "wrong-password-here", None, 60).await);
        assert!(reason.contains("check the master password") && !reason.contains("wrong-password-here"), "{reason}");
        assert!(!VaultSessionCache::is_live(&key));
        // The wrong vault for the integration.
        let reason = refusal(runner.answer(IntegrationOp::VaultUnlock { run: spec("bitwarden", "bw"), vault_kind: VaultKind::OpenBao, credential: SecretString::new(PASSWORD), ttl_secs: 60, server: None }).await);
        assert!(!reason.contains(PASSWORD), "{reason}");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// F6: a vault that does not sync is never left open, and says so.
    #[tokio::test]
    async fn a_vault_that_does_not_sync_is_locked_again_and_refused() {
        let dir = scratch("bw-nosync");
        let (runner, log) = runner(&dir, "bw", FAKE_BW);
        let key = key_of(&runner, &spec("bitwarden", "bw"));
        std::fs::write(format!("{}.nosync", log.display()), "").unwrap();
        let reason = refusal(unlock_bw(&runner, PASSWORD, None, 60).await);
        assert!(reason.contains("could not sync") && !reason.contains(PASSWORD) && !reason.contains(SESSION), "{reason}");
        assert!(!VaultSessionCache::is_live(&key));
        assert_eq!(calls(&log).last().map(String::as_str), Some("lock|session"), "{:?}", calls(&log));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// F5: every step of an unlock shares one deadline, under what the hub
    /// waits: past it nothing more runs, and nothing is held.
    #[tokio::test]
    async fn an_unlock_past_its_deadline_runs_nothing_more() {
        assert!(UNLOCK_WAIT <= Duration::from_secs(40));
        let dir = scratch("bw-late");
        let (runner, log) = runner(&dir, "bw", FAKE_BW);
        let run = spec("bitwarden", "bw");
        let why = bw_unlock(&runner, &run, Instant::now(), PASSWORD, Some("https://vault.example.eu"), 60).await.unwrap_err();
        assert!(why.contains("in time"), "{why}");
        assert!(calls(&log).is_empty(), "{:?}", calls(&log));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// F8: a fetch called off halfway locks its vault on a task of its own,
    /// and no unlock of that profile opens it meanwhile.
    #[tokio::test]
    async fn a_dropped_fetch_locks_before_the_next_unlock_opens() {
        let dir = scratch("bw-dropped");
        let (runner, log) = runner(&dir, "bw", FAKE_BW);
        std::fs::write(format!("{}.slowlock", log.display()), "").unwrap();
        let run = spec("bitwarden", "bw");
        let turn = turn_of(&runner, &run, removals_of(&runner, &run)).await;
        drop(Relock { runner: runner.clone(), run: run.clone(), kind: VaultKind::Bitwarden, session: Some(Zeroizing::new(SESSION.to_owned())), turn });
        unlocked(unlock_bw(&runner, PASSWORD, None, 60).await);
        let said = calls(&log);
        let locked = said.iter().position(|line| line == "locked").unwrap_or_else(|| panic!("{said:?}"));
        let unlock = said.iter().position(|line| line.starts_with("unlock ")).unwrap_or_else(|| panic!("{said:?}"));
        assert!(locked < unlock, "the lock ended before the next unlock began: {said:?}");
        assert!(VaultSessionCache::is_live(&key_of(&runner, &run)), "and never locked the new one");
        VaultSessionCache::evict(&key_of(&runner, &run));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// F8: one vault however its integration's id is spelled.
    #[test]
    fn a_vaults_key_reads_its_integration_in_any_case() {
        let runner = Runner { data: PathBuf::from("/x"), path: OsString::new(), clipboard: super::super::Clipboard::Unavailable, mcp: None };
        assert_eq!(key_of(&runner, &spec(" BitWarden ", "bw")), key_of(&runner, &spec("bitwarden", "bw")));
    }

    /// F9: the part of an item its name asks for holds when the lease gives
    /// the item's id.
    #[tokio::test]
    async fn an_items_id_keeps_the_part_its_name_asks_for() {
        let of = |kind, name: &str, id: &str| fetch_target(kind, name, Some(id)).map(|target| target.to_string());
        let bw = VaultKind::Bitwarden;
        assert_eq!(of(bw, "GitHub#username", "i1").unwrap(), "i1#username");
        assert_eq!(of(bw, "GitHub#field:api", "i1").unwrap(), "i1#field:api");
        assert_eq!(of(bw, "GitHub#username", "i1#totp").unwrap(), "i1#totp", "its own part first");
        assert_eq!(of(bw, "GitHub", "i1").unwrap(), "i1");
        assert_eq!(of(bw, "C# deploy key", "i1").unwrap(), "i1", "a name with a # in it");
        assert_eq!(of(bw, "C#", "i1").unwrap(), "i1", "nor one that ends in it");
        // Its case and the spaces around it aside, each is the part it says.
        for (name, part) in [
            ("GitHub#TOTP", Selector::Totp),
            ("GitHub#Username", Selector::Username),
            ("GitHub # username", Selector::Username),
            ("GitHub# Password ", Selector::Password),
            ("GitHub#NOTES", Selector::Notes),
            ("GitHub#Field: API key", Selector::Field("API key".into())),
        ] {
            assert_eq!(bw_target(&of(bw, name, "i1").unwrap()).unwrap(), ("i1".to_owned(), part.clone()), "{name}");
            assert_eq!(bw_target(name).unwrap(), ("GitHub".to_owned(), part), "{name}, by its name alone");
        }
        let long = format!("GitHub#field:a {}", "b".repeat(FIELD_MOST));
        for name in ["GitHub#usrname", "GitHub#bogus", "GitHub#Bogus", "GitHub#BOGUS", "GitHub # bogus", "GitHub#2fa", "GitHub#field:", "GitHub#Field: ", long.as_str()] {
            assert!(of(bw, name, "i1").is_err(), "{name}: never the password in its place");
        }
        // More after a part, or a sign that only looks like a `#`: refused by
        // its id, by its name alone and with the id's own part.
        for name in [
            "GitHub#totp code",
            "GitHub #TOTP (30s)",
            "GitHub#totp#",
            "GitHub#totp#password",
            "GitHub# (totp) code",
            "GitHub#username: octocat",
            "GitHub#notes, please",
            "GitHub#field API key",
            "GitHub\u{ff03}totp",
            "GitHub\u{ff03} TOTP code",
            "GitHub\u{fe5f}password",
            "GitHub\u{266f}field:pin",
            "GitHub\u{ff03}totp#password",
        ] {
            for id in [None, Some("i1"), Some("i1#totp")] {
                let why = fetch_target(bw, name, id).map(|target| target.to_string()).unwrap_err();
                assert!(why.contains("does not read"), "{name} {id:?}: {why}");
            }
        }
        // A `#` in the name alone, whatever is after it, asks for nothing.
        for name in ["C# deploy key", "F# and C# signing keys", "Team #1 login", "C\u{ff03} deploy key", "C\u{266f} deploy key", "Item # 7 passwords"] {
            assert_eq!(of(bw, name, "i1").unwrap(), "i1", "{name}");
        }
        assert_eq!(of(bw, "C# deploy key#totp", "i1").unwrap(), "i1#totp", "and a part after one");
        assert_eq!(of(VaultKind::OpenBao, "The app#api_key", "secret/app").unwrap(), "secret/app#api_key");
        let dir = scratch("bw-ref");
        let (runner, _log) = runner(&dir, "bw", FAKE_BW);
        unlocked(unlock_bw(&runner, PASSWORD, None, 60).await);
        let read = runner.answer(IntegrationOp::VaultFetchItem { run: spec("bitwarden", "bw"), vault_kind: bw, item_name: "GitHub#username".into(), item_ref: Some("i1".into()) }).await;
        assert_eq!(item(read), "octocat-user");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn each_part_of_an_item_is_read_then_the_vault_is_locked() {
        let dir = scratch("bw-parts");
        let (runner, log) = runner(&dir, "bw", FAKE_BW);
        let key = key_of(&runner, &spec("bitwarden", "bw"));
        for (target, want) in [
            ("github", "pa55-w0rd-value"),
            ("github#password", "pa55-w0rd-value"),
            ("github#username", "octocat-user"),
            ("github#notes", "note-text-here"),
            ("github#field:api", "field-api-value"),
            ("github#totp", "654321"),
        ] {
            unlocked(unlock_bw(&runner, PASSWORD, None, 60).await);
            assert_eq!(item(fetch_of(&runner, "bitwarden", "bw", VaultKind::Bitwarden, target).await), want, "{target}");
            assert!(!VaultSessionCache::is_live(&key), "{target}: locked again");
            let said = calls(&log);
            assert_eq!(said.last().map(String::as_str), Some("lock|session"), "{target}: {said:?}");
        }
        let said = calls(&log);
        assert!(said.iter().any(|line| line == "get item -- github|session"), "{said:?}");
        assert!(said.iter().any(|line| line == "get totp -- github|session"), "{said:?}");
        assert!(!said.iter().any(|line| line.starts_with("export") || line.starts_with("list")), "{said:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_failed_read_still_locks_the_vault() {
        let dir = scratch("bw-error");
        let (runner, log) = runner(&dir, "bw", FAKE_BW);
        let key = key_of(&runner, &spec("bitwarden", "bw"));
        for (target, says) in [("missing", "not found"), ("github#field:pin", "has no field named pin"), ("github#secret", "not a part of an item"), ("-flag", "not a vault item")] {
            unlocked(unlock_bw(&runner, PASSWORD, None, 60).await);
            let reason = refusal(fetch_of(&runner, "bitwarden", "bw", VaultKind::Bitwarden, target).await);
            assert!(reason.contains(says), "{target}: {reason}");
            assert!(!reason.contains(SESSION));
            assert!(!VaultSessionCache::is_live(&key), "{target}");
            assert_eq!(calls(&log).last().map(String::as_str), Some("lock|session"), "{target}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_locked_or_expired_vault_is_never_read() {
        let dir = scratch("bw-locked");
        let (runner, log) = runner(&dir, "bw", FAKE_BW);
        let key = key_of(&runner, &spec("bitwarden", "bw"));
        assert_eq!(refusal(fetch_of(&runner, "bitwarden", "bw", VaultKind::Bitwarden, "github").await), LOCKED);
        assert!(!calls(&log).iter().any(|line| line.starts_with("get")));
        assert_eq!(unlocked(unlock_bw(&runner, PASSWORD, None, 1).await), 1);
        tokio::time::sleep(Duration::from_millis(1_500)).await;
        assert!(!VaultSessionCache::is_live(&key));
        assert_eq!(refusal(fetch_of(&runner, "bitwarden", "bw", VaultKind::Bitwarden, "github").await), LOCKED);
        assert!(!calls(&log).iter().any(|line| line.starts_with("get")), "{:?}", calls(&log));
        // Locked on demand.
        unlocked(unlock_bw(&runner, PASSWORD, None, 60).await);
        assert!(matches!(runner.answer(IntegrationOp::VaultLock { run: spec("bitwarden", "bw"), vault_kind: VaultKind::Bitwarden }).await, IntegrationResult::VaultLocked));
        assert!(!VaultSessionCache::is_live(&key));
        assert_eq!(calls(&log).last().map(String::as_str), Some("lock|session"));
        let _ = std::fs::remove_dir_all(dir);
    }

    fn wipe(runner: &Runner, integration: &str) -> tokio::task::JoinHandle<IntegrationResult> {
        let (runner, integration_id) = (runner.clone(), integration.to_owned());
        tokio::spawn(async move { runner.answer(IntegrationOp::ProfileWipe { integration_id, profile: "work".into() }).await })
    }

    /// An order that waited behind its profile's removal runs nothing: no
    /// credential reaches a program, and the folder is not made again.
    #[tokio::test]
    async fn an_order_behind_a_removal_runs_nothing_and_makes_no_folder() {
        for (integration, program, kind, script, credential) in [("bitwarden", "bw", VaultKind::Bitwarden, FAKE_BW, PASSWORD), ("openbao", "bao", VaultKind::OpenBao, FAKE_BAO, TOKEN)] {
            let dir = scratch("behind-removal");
            let (runner, log) = runner(&dir, program, script);
            let run = spec(integration, program);
            let folder = runner.profile_dir(integration, "work").unwrap();
            let orders = [
                IntegrationOp::VaultUnlock { run: run.clone(), vault_kind: kind, credential: SecretString::new(credential), ttl_secs: 60, server: None },
                IntegrationOp::VaultFetchItem { run: run.clone(), vault_kind: kind, item_name: "github".into(), item_ref: None },
                IntegrationOp::VaultLock { run: run.clone(), vault_kind: kind },
            ];
            for order in orders {
                let said = format!("{integration} {}", match &order {
                    IntegrationOp::VaultUnlock { .. } => "unlock",
                    IntegrationOp::VaultFetchItem { .. } => "fetch",
                    _ => "lock",
                });
                // Turns are given in the order asked: the removal's first.
                let busy = runner.profile_lock(integration, "work").lock_owned().await;
                let removal = wipe(&runner, integration);
                tokio::time::sleep(Duration::from_millis(50)).await;
                let order = tokio::spawn({
                    let runner = runner.clone();
                    async move { runner.answer(order).await }
                });
                tokio::time::sleep(Duration::from_millis(50)).await;
                drop(busy);
                assert!(matches!(removal.await.unwrap(), IntegrationResult::ProfileWiped { .. }), "{said}");
                assert_eq!(refusal(order.await.unwrap()), PROFILE_REMOVED, "{said}");
                assert!(!folder.exists(), "{said}: its folder is made again");
                assert!(!VaultSessionCache::is_live(&key_of(&runner, &run)), "{said}");
            }
            assert_eq!(calls(&log), Vec::<String>::new(), "{integration}: nothing ran");
            // Added again under the same name: it opens as any profile does.
            assert_eq!(unlocked(runner.answer(IntegrationOp::VaultUnlock { run, vault_kind: kind, credential: SecretString::new(credential), ttl_secs: 60, server: None }).await), 60);
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// `#64596` P2-2: a lock that comes after its profile's removal, as the
    /// hub's own does once it hears an order was refused, has nothing to
    /// lock: nothing is run, and the folder is not made again. One for a
    /// profile that is here still runs.
    #[tokio::test]
    async fn a_lock_after_a_removal_runs_nothing_and_makes_no_folder() {
        for (integration, program, kind, script, credential) in [("bitwarden", "bw", VaultKind::Bitwarden, FAKE_BW, PASSWORD), ("openbao", "bao", VaultKind::OpenBao, FAKE_BAO, TOKEN)] {
            let dir = scratch("lock-after-removal");
            let (runner, log) = runner(&dir, program, script);
            let run = spec(integration, program);
            let folder = runner.profile_dir(integration, "work").unwrap();
            let lock = || runner.answer(IntegrationOp::VaultLock { run: run.clone(), vault_kind: kind });
            unlocked(runner.answer(IntegrationOp::VaultUnlock { run: run.clone(), vault_kind: kind, credential: SecretString::new(credential), ttl_secs: 60, server: None }).await);
            assert!(folder.exists());
            assert!(matches!(lock().await, IntegrationResult::VaultLocked));
            assert!(matches!(lock().await, IntegrationResult::VaultLocked), "locked already");
            let locks = calls(&log).iter().filter(|line| line.starts_with("lock")).count();
            assert_eq!(locks, if kind == VaultKind::Bitwarden { 2 } else { 0 }, "{integration}: {:?}", calls(&log));
            assert!(matches!(wipe(&runner, integration).await.unwrap(), IntegrationResult::ProfileWiped { .. }));
            let ran = calls(&log).len();
            assert!(matches!(lock().await, IntegrationResult::VaultLocked), "{integration}");
            assert!(!folder.exists(), "{integration}: its folder is made again");
            assert_eq!(calls(&log).len(), ran, "{integration}: nothing ran");
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// `#64596` P2-3: `bw`, and it alone, is told the roots the host trusts
    /// under the name it reads, and only a whole path.
    #[test]
    fn only_bitwardens_program_is_told_the_hosts_roots_its_own_way() {
        let told = |integration: &str, program: &str, roots: Option<&str>| {
            let mut env: BTreeMap<String, String> = roots.map(|roots| ("SSL_CERT_FILE".to_owned(), roots.to_owned())).into_iter().collect();
            trust_the_hosts_roots(&spec(integration, program), &mut env);
            assert_eq!(env.get("SSL_CERT_FILE").map(String::as_str), roots, "left as it was");
            env.remove("NODE_EXTRA_CA_CERTS")
        };
        assert_eq!(told("bitwarden", "bw", Some("/etc/roots.pem")).as_deref(), Some("/etc/roots.pem"));
        for (integration, program, roots) in [("bitwarden", "bw", None), ("bitwarden", "bw", Some("roots.pem")), ("bitwarden", "other", Some("/etc/roots.pem")), ("openbao", "bao", Some("/etc/roots.pem")), ("example", "bw", Some("/etc/roots.pem"))] {
            assert_eq!(told(integration, program, roots), None, "{integration} {program} {roots:?}");
        }
        // Never another's to say.
        assert!(pill_proto::integrations_exec::env_reserved("NODE_EXTRA_CA_CERTS") && ephemeral_env_reserved(&spec("bitwarden", "bw"), "NODE_EXTRA_CA_CERTS"));
    }

    /// A profile removed, or its secrets cleared, while its vault is open:
    /// the session goes at once, and its deadline runs nothing after.
    #[tokio::test]
    async fn a_removal_drops_an_open_vaults_session_and_its_deadline_makes_no_folder() {
        let dir = scratch("open-removal");
        let (runner, log) = runner(&dir, "bw", FAKE_BW);
        let key = key_of(&runner, &spec("bitwarden", "bw"));
        let folder = runner.profile_dir("bitwarden", "work").unwrap();
        assert_eq!(unlocked(unlock_bw(&runner, PASSWORD, None, 1).await), 1);
        assert!(VaultSessionCache::is_live(&key) && folder.exists());
        assert!(matches!(wipe(&runner, "bitwarden").await.unwrap(), IntegrationResult::ProfileWiped { removed_profile_dir: true, .. }));
        assert!(!VaultSessionCache::is_live(&key), "none held past the removal");
        let ran = calls(&log).len();
        tokio::time::sleep(Duration::from_millis(1_500)).await;
        assert!(!folder.exists(), "its deadline made no folder");
        assert_eq!(calls(&log).len(), ran, "nor ran anything");
        // Its kept secrets cleared: the same, its folder left as it is.
        assert_eq!(unlocked(unlock_bw(&runner, PASSWORD, None, 60).await), 60);
        runner.answer(IntegrationOp::ProfileSecretClear { integration_id: "bitwarden".into(), profile: "work".into(), keys: Vec::new() }).await;
        assert!(!VaultSessionCache::is_live(&key));
        assert_eq!(refusal(fetch_of(&runner, "bitwarden", "bw", VaultKind::Bitwarden, "github").await), LOCKED);
        assert!(folder.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn an_ordinary_run_never_sees_the_session() {
        let dir = scratch("bw-exec");
        let (runner, _log) = runner(&dir, "bw", FAKE_BW);
        let key = key_of(&runner, &spec("bitwarden", "bw"));
        unlocked(unlock_bw(&runner, PASSWORD, None, 60).await);
        let mut run = spec("bitwarden", "bw");
        run.argv = vec!["envcheck".into()];
        match runner.answer(IntegrationOp::Exec { run, timeout_ms: 10_000, max_output_bytes: 4096, stdin: None, raw_stdout: false, ephemeral_secrets: BTreeMap::new(), input_files: Vec::new(), input_spool: None }).await {
            IntegrationResult::Ran(out) => assert_eq!(out.stdout, "session=none\n"),
            other => panic!("{other:?}"),
        }
        assert!(VaultSessionCache::is_live(&key), "an ordinary run neither reads nor takes it");
        VaultSessionCache::evict(&key);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn openbao_reads_kv_v1_and_v2_then_drops_the_token() {
        let dir = scratch("bao");
        let (runner, log) = runner(&dir, "bao", FAKE_BAO);
        let key = key_of(&runner, &spec("openbao", "bao"));
        let reason = refusal(unlock_bao(&runner, "s.badtoken0000000").await);
        assert_eq!(reason, "OpenBao did not accept that token");
        assert!(!VaultSessionCache::is_live(&key));
        for (target, want) in [("secret/v2", "v2-value-xyz"), ("secret/v2#other", "o2-value"), ("secret/v2one", "only-one-pass"), ("kv/v1#pass", "v1-pass-value"), ("kv/v1data#pass", "v1-beside-data"), ("kv/num", "5432")] {
            assert_eq!(unlocked(unlock_bao(&runner, TOKEN).await), 120);
            assert_eq!(item(fetch_of(&runner, "openbao", "bao", VaultKind::OpenBao, target).await), want, "{target}");
            assert!(!VaultSessionCache::is_live(&key), "{target}");
        }
        for (target, says) in [("kv/v1", "several fields"), ("secret/v2#nope", "has no nope"), ("missing/path", "nothing is kept"), ("-x", "not an OpenBao"), ("/abs", "not an OpenBao"), ("a/../b", "not an OpenBao"), ("a b", "not an OpenBao")] {
            unlocked(unlock_bao(&runner, TOKEN).await);
            let reason = refusal(fetch_of(&runner, "openbao", "bao", VaultKind::OpenBao, target).await);
            assert!(reason.contains(says), "{target}: {reason}");
            assert!(!reason.contains(TOKEN));
            assert!(!VaultSessionCache::is_live(&key), "{target}");
        }
        let said = calls(&log);
        assert!(said.iter().any(|line| line == "token lookup -format=json|token"), "{said:?}");
        assert!(said.iter().any(|line| line == "kv get -format=json -- secret/v2|token"), "{said:?}");
        assert!(!said.iter().any(|line| line.contains(TOKEN) || line.starts_with("login")), "{said:?}");
        assert!(!files_hold(&runner.data.join(super::super::DIR).join(super::super::PROFILES), TOKEN));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// `itm_01MAV3NFW57EHHTM8DWCGA0K3D`: `bao` given no token uses the one in
    /// `~/.vault-token`. An unlock, a read and an ordinary run all have the
    /// profile's own `HOME`, on macOS too, so none finds the person's; an
    /// ordinary run is given none while the vault is open, and none is left
    /// there for the next.
    #[tokio::test]
    async fn openbao_never_runs_in_the_persons_home() {
        let dir = scratch("bao-home");
        let (runner, log) = runner(&dir, "bao", FAKE_BAO);
        let profile = runner.profile_dir("openbao", "work").unwrap();
        let home = profile.join(super::super::ISOLATED_HOME.1);
        // Only macOS leaves `HOME` the person's, so its answer (`false`) is
        // asked for by name: elsewhere the runs below pass without the flag.
        let own = own_run(&spec("openbao", "bao"));
        assert!(own.isolate_home, "a vault's own step keeps what its run asked for");
        let on_macos = super::super::home_of(false, &own, &profile, Some("/Users/ada".to_owned()));
        assert_eq!(on_macos.as_deref(), home.to_str(), "macOS: the profile's, never the person's");
        let nothing = format!("home={} token=none kept=none\n", home.display());
        let ordinary = || async {
            match exec(&runner, IntegrationRunSpec { argv: vec!["home".into()], secret_envs: vec!["BAO_TOKEN".into()], ..spec("openbao", "bao") }, BTreeMap::new()).await {
                IntegrationResult::Ran(out) => out.stdout,
                other => panic!("{other:?}"),
            }
        };
        assert_eq!(ordinary().await, nothing, "before any unlock");
        unlocked(unlock_bao(&runner, TOKEN).await);
        assert_eq!(ordinary().await, nothing, "while its vault is open");
        assert_eq!(item(fetch_of(&runner, "openbao", "bao", VaultKind::OpenBao, "secret/v2").await), "v2-value-xyz");
        assert_eq!(ordinary().await, nothing, "after a secret is read");
        let homes = calls(&log.with_extension("log.homes"));
        assert_eq!(homes.len(), calls(&log).len());
        assert!(homes.iter().all(|one| Path::new(one) == home), "{homes:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    const LEASED: &str = "lease-secret-value-1";

    fn leased(name: &str, value: &str) -> BTreeMap<String, SecretString> {
        BTreeMap::from([(name.to_owned(), SecretString::new(value))])
    }

    async fn exec(runner: &Runner, run: IntegrationRunSpec, leased: BTreeMap<String, SecretString>) -> IntegrationResult {
        runner.answer(IntegrationOp::Exec { run, timeout_ms: 10_000, max_output_bytes: 64 * 1024, stdin: None, raw_stdout: false, ephemeral_secrets: leased, input_files: Vec::new(), input_spool: None }).await
    }

    #[tokio::test]
    async fn a_leased_value_reaches_the_environment_alone_and_is_scrubbed() {
        use base64::Engine as _;
        let dir = scratch("ephemeral");
        let (runner, _log) = runner(&dir, "ex-tool", "#!/bin/sh\nif [ \"$LEASED_VALUE\" = 'lease-secret-value-1' ]; then echo present; fi\necho \"got=$LEASED_VALUE\"\nprintf '%s' \"$LEASED_VALUE\" | base64\n");
        match exec(&runner, spec("example", "ex-tool"), leased("LEASED_VALUE", LEASED)).await {
            IntegrationResult::Ran(out) => {
                assert!(out.stdout.contains("present"), "{out:?}");
                assert!(!out.stdout.contains(LEASED), "{out:?}");
                let encoded = base64::engine::general_purpose::STANDARD.encode(LEASED);
                assert!(!out.stdout.contains(&encoded), "{out:?}");
            }
            other => panic!("{other:?}"),
        }
        // None without a lease.
        match exec(&runner, spec("example", "ex-tool"), BTreeMap::new()).await {
            IntegrationResult::Ran(out) => assert!(!out.stdout.contains("present") && out.stdout.contains("got=\n"), "{out:?}"),
            other => panic!("{other:?}"),
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_lease_in_a_word_or_a_reserved_variable_is_refused() {
        let dir = scratch("ephemeral-refused");
        let marker = dir.join("ran");
        let (runner, _log) = runner(&dir, "ex-tool", &format!("#!/bin/sh\ntouch '{}'\n", marker.display()));
        let mut worded = spec("example", "ex-tool");
        worded.argv = vec![format!("--token={LEASED}")];
        let reason = refusal(exec(&runner, worded, leased("LEASED_VALUE", LEASED)).await);
        assert!(reason.contains("LEASED_VALUE") && !reason.contains(LEASED), "{reason}");
        let mut kept = spec("example", "ex-tool");
        kept.secret_envs = vec!["MY_TOKEN".into()];
        let reason = refusal(exec(&runner, kept, leased("MY_TOKEN", LEASED)).await);
        assert!(reason.contains("MY_TOKEN") && !reason.contains(LEASED), "{reason}");
        for name in ["PATH", "HOME", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "PILL_THING", "lower_case"] {
            let reason = refusal(exec(&runner, spec("example", "ex-tool"), leased(name, LEASED)).await);
            assert!(reason.contains("cannot carry a leased secret") && !reason.contains(LEASED), "{name}: {reason}");
        }
        let reason = refusal(exec(&runner, spec("example", "ex-tool"), leased("LEASED_VALUE", "abc")).await);
        assert!(reason.contains("too short"), "{reason}");
        let many: BTreeMap<String, SecretString> = (0..=EPHEMERAL_SECRETS_MOST).map(|i| (format!("LEASED{i}_VALUE"), SecretString::new(format!("{LEASED}-{i}")))).collect();
        let reason = refusal(exec(&runner, spec("example", "ex-tool"), many).await);
        assert!(reason.contains("at most"), "{reason}");
        assert!(!marker.exists(), "nothing ran");
        let _ = std::fs::remove_dir_all(dir);
    }
}
