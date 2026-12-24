//! The assistant's picture on the channels: each running channel whose
//! plugin sets a profile photo (spec 2, `profile_photo`) is given the
//! workspace's `assistant_picture` when it changes, and has it cleared when
//! it is taken off.
//!
//! What each channel was last given is kept in a ledger,
//! `<data>/channel-profile-sync.json`, written whole, flushed and put in
//! place: a hub started again never uploads a picture the channel already
//! shows (providers limit how often: Linq's is three in ten minutes). Each
//! entry names the account it was given on (a short hash of the channel's
//! secrets' names and kept versions, its line and its own address, never a
//! secret's value): another bot or line under the same channel's name is
//! a channel never given one. A picture that failed, or the plugin skipped
//! (a shared line, a plan without it), is not tried again until the
//! picture changes or the channel is started again, by the hub's own start
//! too; a restart while a call is out has it tried once more as it ends.
//!
//! A channel Pill never gave a picture is never cleared: with no ledger
//! entry (or one of another account) and no picture set, nothing is sent,
//! so a bot's or a line's own avatar, set by hand, stays. Once Pill gave
//! one, a new picture replaces it and none clears it.
//!
//! Each channel is worked in the background, one call at a time, and the
//! latest picture wins: once a call ends, the channel is held to what is
//! wanted then. The picture's bytes are staged for the plugin in the
//! channel's own `tmp` (owner-only, made new, never through a link) and
//! removed once it answers, or the call is dropped. A failure is said in
//! the log and never touches the channel's health.

use std::collections::{BTreeMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use pill_plugin::host::Host;
use pill_plugin::protocol::{ProfilePhotoResult, SetProfilePhoto};
use serde::{Deserialize, Serialize};

use crate::pictures::Pictures;

/// The ledger's file, in the hub's data folder.
pub const LEDGER: &str = "channel-profile-sync.json";

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// What one channel was last given.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    /// The account it was given on ([`crate::channels::RecordBook::channel_accounts`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// The picture the channel shows as Pill set it; none: Pill cleared it,
    /// or never gave it one.
    #[serde(default)]
    pub applied: Option<String>,
    /// The picture (or, with none, the clearing) last tried that did not
    /// take: not tried again until what is wanted changes or the channel
    /// is started again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<Failed>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Failed {
    #[serde(default)]
    pub picture: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Ledger {
    #[serde(default)]
    channels: BTreeMap<String, Entry>,
}

/// What the workspace wants every channel to show: the picture (none: no
/// picture) and the assistant's name, for a provider that needs one.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Wanted {
    pub picture: Option<String>,
    pub name: Option<String>,
}

/// What a channel on `account` is sent now: a picture, none (cleared), or
/// nothing at all (the outer none). A channel with no entry, or one of
/// another account, is only ever given a picture, never cleared.
pub fn plan(entry: Option<&Entry>, account: Option<&str>, want: Option<&str>) -> Option<Option<String>> {
    match entry.filter(|entry| entry.account.as_deref() == account) {
        None => want.map(|at| Some(at.to_owned())),
        Some(entry) if entry.applied.as_deref() == want => None,
        Some(entry) if entry.failed.as_ref().is_some_and(|failed| failed.picture.as_deref() == want) => None,
        Some(_) => Some(want.map(str::to_owned)),
    }
}

/// What sets a channel's profile photo: the plugin host, or a stand-in.
pub trait ProfileSetter: Send + Sync + 'static {
    fn sets_profile_photo(&self, channel: &str) -> bool;
    fn set_profile_photo<'a>(&'a self, channel: &'a str, photo: SetProfilePhoto) -> Pin<Box<dyn Future<Output = Result<ProfilePhotoResult, String>> + Send + 'a>>;
}

impl ProfileSetter for Host {
    fn sets_profile_photo(&self, channel: &str) -> bool {
        Host::sets_profile_photo(self, channel)
    }

    fn set_profile_photo<'a>(&'a self, channel: &'a str, photo: SetProfilePhoto) -> Pin<Box<dyn Future<Output = Result<ProfilePhotoResult, String>> + Send + 'a>> {
        Box::pin(async move { Host::set_profile_photo(self, channel, photo).await.map_err(|err| err.message) })
    }
}

/// The channels' pictures kept in step with the workspace's.
#[derive(Clone)]
pub struct ProfileSync {
    shared: Arc<Shared>,
}

struct Shared {
    ledger_path: PathBuf,
    /// The hub's data folder: a channel stages in `channels/<name>/tmp`.
    data: PathBuf,
    pictures: Pictures,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    ledger: Ledger,
    /// What is wanted now.
    wanted: Wanted,
    /// The record's channels, and each running one's account, as last told.
    known: Vec<String>,
    accounts: BTreeMap<String, String>,
    /// The channels being worked now.
    busy: HashSet<String>,
    /// Busy channels started again while their call was out: what that
    /// call ends with is not kept as failed, and the channel is tried again.
    retry: HashSet<String>,
}

impl ProfileSync {
    /// The ledger under `data`, read once; one that cannot be read is
    /// started afresh (and said), so nothing is ever cleared by it.
    pub fn open(data: &Path) -> ProfileSync {
        let ledger_path = data.join(LEDGER);
        let ledger = match std::fs::read(&ledger_path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|err| {
                eprintln!("pill-hub: {} could not be read ({err}); the channels' pictures are kept afresh", ledger_path.display());
                Ledger::default()
            }),
            Err(_) => Ledger::default(),
        };
        ProfileSync {
            shared: Arc::new(Shared {
                ledger_path,
                data: data.to_owned(),
                pictures: Pictures::new(data.join("pictures")),
                state: Mutex::new(State { ledger, ..State::default() }),
            }),
        }
    }

    /// What the ledger has for a channel.
    pub fn entry(&self, channel: &str) -> Option<Entry> {
        locked(&self.shared.state).ledger.channels.get(channel).cloned()
    }

    /// Whether a channel is being worked now.
    pub fn busy(&self, channel: &str) -> bool {
        locked(&self.shared.state).busy.contains(channel)
    }

    /// Holds each running channel that sets a profile photo to `wanted`,
    /// on its account (`accounts`, by channel): those `known` (the
    /// record's channels) are kept in the ledger, any other forgotten;
    /// those `restarted` have what failed tried again (one being worked
    /// is tried again once its call ends). A channel already being worked
    /// is held to `wanted` once its call ends.
    pub fn sync(&self, setter: Arc<dyn ProfileSetter>, running: &[String], known: &[String], accounts: &BTreeMap<String, String>, wanted: Wanted, restarted: &[String]) {
        let mut state = locked(&self.shared.state);
        let before = state.ledger.clone();
        state.ledger.channels.retain(|channel, _| known.iter().any(|known| known == channel));
        for channel in restarted {
            if let Some(entry) = state.ledger.channels.get_mut(channel) {
                entry.failed = None;
            }
            if state.busy.contains(channel) {
                state.retry.insert(channel.clone());
            }
        }
        if state.ledger != before {
            self.shared.persist(&state.ledger);
        }
        state.wanted = wanted;
        state.known = known.to_vec();
        state.accounts = accounts.clone();
        for channel in running {
            if state.busy.contains(channel) || !setter.sets_profile_photo(channel) {
                continue;
            }
            let account = state.accounts.get(channel).cloned();
            let Some(target) = plan(state.ledger.channels.get(channel), account.as_deref(), state.wanted.picture.as_deref()) else { continue };
            state.busy.insert(channel.clone());
            let (shared, setter, channel) = (self.shared.clone(), setter.clone(), channel.clone());
            tokio::spawn(async move { shared.work(setter, channel, account, target).await });
        }
    }
}

impl Shared {
    /// One channel worked until it is as wanted, or what is wanted failed.
    async fn work(self: Arc<Self>, setter: Arc<dyn ProfileSetter>, channel: String, mut account: Option<String>, mut target: Option<String>) {
        loop {
            let name = locked(&self.state).wanted.name.clone();
            let outcome = self.apply(&*setter, &channel, target.clone(), name).await;
            let mut state = locked(&self.state);
            let retry = state.retry.remove(&channel);
            // Forgotten while the call was out: nothing is kept of it.
            if !state.known.contains(&channel) {
                state.busy.remove(&channel);
                return;
            }
            let what = target.as_deref().map_or_else(|| "cleared".to_owned(), |at| format!("set to {}", short(at)));
            let entry = state.ledger.channels.entry(channel.clone()).or_default();
            if entry.account != account {
                *entry = Entry { account: account.clone(), ..Entry::default() };
            }
            match outcome {
                Ok(result) if result.applied => {
                    entry.applied = target.clone();
                    entry.failed = None;
                }
                Ok(result) => {
                    eprintln!("pill-hub: channel {channel}'s profile photo was not {what}: {}", result.skipped_reason.as_deref().unwrap_or("its plugin skipped it"));
                    entry.failed = (!retry).then(|| Failed { picture: target.clone() });
                }
                Err(why) => {
                    eprintln!("pill-hub: channel {channel}'s profile photo was not {what}: {why}");
                    entry.failed = (!retry).then(|| Failed { picture: target.clone() });
                }
            }
            let ledger = state.ledger.clone();
            self.persist(&ledger);
            account = state.accounts.get(&channel).cloned();
            match plan(state.ledger.channels.get(&channel), account.as_deref(), state.wanted.picture.as_deref()) {
                Some(next) => target = next,
                None => {
                    state.busy.remove(&channel);
                    return;
                }
            }
        }
    }

    /// One call to the plugin: the picture staged for it, then removed.
    async fn apply(&self, setter: &dyn ProfileSetter, channel: &str, target: Option<String>, name: Option<String>) -> Result<ProfilePhotoResult, String> {
        let Some(at) = target else {
            return setter.set_profile_photo(channel, SetProfilePhoto { assistant_name: name, ..SetProfilePhoto::default() }).await;
        };
        let picture = self.pictures.get(&at).ok_or_else(|| format!("no picture is kept at {}", short(&at)))?;
        let ext = match picture.media_type {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            _ => "webp",
        };
        let staging = self.data.join("channels").join(crate::channels::file_name(channel)).join("tmp");
        let staged = stage(&staging, &staging.join(format!("profile-{}.{ext}", short(&at))), &picture.bytes)?;
        let photo = SetProfilePhoto {
            path: Some(staged.0.to_string_lossy().into_owned()),
            media_type: Some(picture.media_type.to_owned()),
            sha256: Some(at.clone()),
            assistant_name: name,
        };
        let result = setter.set_profile_photo(channel, photo).await;
        drop(staged);
        result
    }

    /// The ledger written whole, flushed to disk and put in place; a
    /// failure is said.
    fn persist(&self, ledger: &Ledger) {
        use std::io::Write;
        let partial = self.ledger_path.with_extension("json.partial");
        let written = serde_json::to_vec_pretty(ledger).map_err(|err| err.to_string()).and_then(|bytes| {
            let mut file = std::fs::File::create(&partial).map_err(|err| err.to_string())?;
            file.write_all(&bytes).and_then(|()| file.sync_all()).map_err(|err| err.to_string())?;
            std::fs::rename(&partial, &self.ledger_path).map_err(|err| err.to_string())
        });
        if let Err(why) = written {
            let _ = std::fs::remove_file(&partial);
            eprintln!("pill-hub: {} could not be written: {why}", self.ledger_path.display());
        }
    }
}

/// A staged file, removed when it is dropped: once the plugin answered,
/// or when the call is dropped part way (the hub stopping).
struct Staged(PathBuf);

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// A picture's bytes in a new file only the hub's user reads. Whatever is
/// at `path` already (a file left behind, a link planted in the plugin's
/// `tmp`) is removed first, and the file is made new: never opened through
/// a link.
fn stage(dir: &Path, path: &Path, bytes: &[u8]) -> Result<Staged, String> {
    use std::io::Write;
    std::fs::create_dir_all(dir).map_err(|err| format!("{}: {err}", dir.display()))?;
    match std::fs::remove_file(path) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => return Err(format!("{}: {err}", path.display())),
        _ => {}
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|err| format!("{}: {err}", path.display()))?;
    // Made here: removed with any error from now on.
    let staged = Staged(path.to_owned());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600)).map_err(|err| format!("{}: {err}", path.display()))?;
    }
    file.write_all(bytes).map_err(|err| format!("{}: {err}", path.display()))?;
    Ok(staged)
}

/// A picture's place, short: the first twelve of its hash.
fn short(at: &str) -> &str {
    let hex = at.strip_prefix("sha256:").unwrap_or(at);
    &hex[..hex.len().min(12)]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::time::Duration;

    type RecordedCall = (String, SetProfilePhoto, Option<Vec<u8>>, Option<u32>);

    /// A plugin host that keeps what it was asked, and answers as told.
    #[derive(Default)]
    struct StandIn {
        sets: Vec<String>,
        calls: Mutex<Vec<RecordedCall>>,
        answer: Mutex<Option<Result<ProfilePhotoResult, String>>>,
        /// Answers taken one a call, before `answer`.
        queue: Mutex<std::collections::VecDeque<Result<ProfilePhotoResult, String>>>,
        hold: Mutex<Option<Arc<tokio::sync::Notify>>>,
    }

    impl StandIn {
        fn setting(channels: &[&str]) -> Arc<StandIn> {
            Arc::new(StandIn { sets: channels.iter().map(|c| c.to_string()).collect(), ..StandIn::default() })
        }

        fn calls(&self) -> Vec<RecordedCall> {
            locked(&self.calls).clone()
        }
    }

    impl ProfileSetter for StandIn {
        fn sets_profile_photo(&self, channel: &str) -> bool {
            self.sets.iter().any(|one| one == channel)
        }

        fn set_profile_photo<'a>(&'a self, channel: &'a str, photo: SetProfilePhoto) -> Pin<Box<dyn Future<Output = Result<ProfilePhotoResult, String>> + Send + 'a>> {
            Box::pin(async move {
                // What the plugin would read, and who may read it.
                let staged = photo.path.as_ref().map(|path| std::fs::read(path).unwrap());
                #[cfg(unix)]
                let mode = photo.path.as_ref().map(|path| {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
                });
                #[cfg(not(unix))]
                let mode = None;
                locked(&self.calls).push((channel.to_owned(), photo, staged, mode));
                let hold = locked(&self.hold).clone();
                if let Some(hold) = hold {
                    hold.notified().await;
                }
                let queued = locked(&self.queue).pop_front();
                queued.or_else(|| locked(&self.answer).clone()).unwrap_or_else(|| Ok(ProfilePhotoResult::applied()))
            })
        }
    }

    const JPEG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nmore";

    fn data(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-hub-profile-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn keep(data: &Path, bytes: &[u8]) -> String {
        Pictures::new(data.join("pictures")).put(bytes).unwrap().0
    }

    /// One round of `sync`, every channel on no account in particular.
    fn go(sync: &ProfileSync, host: &Arc<StandIn>, running: &[String], known: &[String], picture: Option<String>, name: Option<String>, restarted: &[String]) {
        sync.sync(host.clone(), running, known, &BTreeMap::new(), Wanted { picture, name }, restarted);
    }

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|n| n.to_string()).collect()
    }

    async fn settled(sync: &ProfileSync, channels: &[&str]) {
        for _ in 0..400 {
            if channels.iter().all(|channel| !sync.busy(channel)) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("the channels never settled");
    }

    #[test]
    fn a_channel_never_given_one_is_never_cleared() {
        assert_eq!(plan(None, None, None), None);
        assert_eq!(plan(None, None, Some("sha256:a")), Some(Some("sha256:a".into())));
        let applied = Entry { account: None, applied: Some("sha256:a".into()), failed: None };
        assert_eq!(plan(Some(&applied), None, Some("sha256:a")), None);
        assert_eq!(plan(Some(&applied), None, Some("sha256:b")), Some(Some("sha256:b".into())));
        assert_eq!(plan(Some(&applied), None, None), Some(None), "one Pill gave is cleared");
        let failed = Entry { account: None, applied: None, failed: Some(Failed { picture: Some("sha256:b".into()) }) };
        assert_eq!(plan(Some(&failed), None, Some("sha256:b")), None, "what failed waits");
        assert_eq!(plan(Some(&failed), None, None), None, "a channel never given one is still never cleared");
        assert_eq!(plan(Some(&failed), None, Some("sha256:c")), Some(Some("sha256:c".into())));
    }

    #[tokio::test]
    async fn first_start_with_no_picture_sends_nothing() {
        let data = data("first-none");
        let sync = ProfileSync::open(&data);
        let host = StandIn::setting(&["tg"]);
        go(&sync, &host, &names(&["tg"]), &names(&["tg"]), None, None, &[]);
        settled(&sync, &["tg"]).await;
        assert!(host.calls().is_empty(), "a bot's own avatar is never cleared");
        assert_eq!(sync.entry("tg"), None);
    }

    #[tokio::test]
    async fn a_picture_is_staged_owner_only_given_once_and_removed() {
        let data = data("set");
        let at = keep(&data, JPEG);
        let sync = ProfileSync::open(&data);
        let host = StandIn::setting(&["tg"]);
        go(&sync, &host, &names(&["tg", "wa"]), &names(&["tg", "wa"]), Some(at.clone()), Some("Jarvis".into()), &[]);
        settled(&sync, &["tg"]).await;
        let calls = host.calls();
        assert_eq!(calls.len(), 1, "only the channel that sets one is asked: {calls:?}");
        let (channel, photo, staged, mode) = &calls[0];
        assert_eq!(channel, "tg");
        assert_eq!((photo.media_type.as_deref(), photo.sha256.as_deref(), photo.assistant_name.as_deref()), (Some("image/jpeg"), Some(at.as_str()), Some("Jarvis")));
        assert_eq!(staged.as_deref(), Some(JPEG));
        if cfg!(unix) {
            assert_eq!(*mode, Some(0o600));
        }
        let path = PathBuf::from(photo.path.clone().unwrap());
        assert!(path.starts_with(data.join("channels")) && path.parent().unwrap().ends_with("tmp"), "{}", path.display());
        assert!(!path.exists(), "the staged file is removed once the plugin answers");
        assert_eq!(sync.entry("tg"), Some(Entry { account: None, applied: Some(at.clone()), failed: None }));
        // The same picture again sends nothing.
        go(&sync, &host, &names(&["tg"]), &names(&["tg"]), Some(at.clone()), Some("Jarvis".into()), &[]);
        settled(&sync, &["tg"]).await;
        assert_eq!(host.calls().len(), 1);
    }

    #[tokio::test]
    async fn a_hub_started_again_never_uploads_what_a_channel_shows() {
        let data = data("restart");
        let at = keep(&data, JPEG);
        let host = StandIn::setting(&["lq"]);
        {
            let sync = ProfileSync::open(&data);
            go(&sync, &host, &names(&["lq"]), &names(&["lq"]), Some(at.clone()), None, &[]);
            settled(&sync, &["lq"]).await;
        }
        assert_eq!(host.calls().len(), 1);
        let ledger: Value = serde_json::from_slice(&std::fs::read(data.join(LEDGER)).unwrap()).unwrap();
        assert_eq!(ledger["channels"]["lq"]["applied"], at.as_str());
        let again = ProfileSync::open(&data);
        go(&again, &host, &names(&["lq"]), &names(&["lq"]), Some(at.clone()), None, &[]);
        settled(&again, &["lq"]).await;
        assert_eq!(host.calls().len(), 1, "unchanged: never uploaded again");
        // Changed, then taken off: replaced, then cleared.
        let other = keep(&data, PNG);
        go(&again, &host, &names(&["lq"]), &names(&["lq"]), Some(other.clone()), None, &[]);
        settled(&again, &["lq"]).await;
        go(&again, &host, &names(&["lq"]), &names(&["lq"]), None, None, &[]);
        settled(&again, &["lq"]).await;
        let calls = host.calls();
        assert_eq!(calls.len(), 3);
        assert_eq!((calls[1].1.sha256.as_deref(), calls[1].1.media_type.as_deref()), (Some(other.as_str()), Some("image/png")));
        assert!(calls[2].1.is_clear() && calls[2].2.is_none(), "cleared with no file");
        assert_eq!(again.entry("lq"), Some(Entry { account: None, applied: None, failed: None }));
    }

    #[tokio::test]
    async fn a_skip_or_a_failure_waits_for_a_change_or_a_restart() {
        let data = data("failed");
        let at = keep(&data, JPEG);
        let sync = ProfileSync::open(&data);
        let host = StandIn::setting(&["sb"]);
        *locked(&host.answer) = Some(Ok(ProfilePhotoResult::skipped("a shared line")));
        let all = names(&["sb"]);
        go(&sync, &host, &all, &all, Some(at.clone()), None, &[]);
        settled(&sync, &["sb"]).await;
        assert_eq!(sync.entry("sb"), Some(Entry { account: None, applied: None, failed: Some(Failed { picture: Some(at.clone()) }) }));
        for _ in 0..3 {
            go(&sync, &host, &all, &all, Some(at.clone()), None, &[]);
            settled(&sync, &["sb"]).await;
        }
        assert_eq!(host.calls().len(), 1, "never tried again on its own");
        // Taken off: a channel Pill never gave one is not cleared.
        go(&sync, &host, &all, &all, None, None, &[]);
        settled(&sync, &["sb"]).await;
        assert_eq!(host.calls().len(), 1);
        // The channel started again: tried once more.
        *locked(&host.answer) = Some(Err("the provider is down".into()));
        go(&sync, &host, &all, &all, Some(at.clone()), None, &all);
        settled(&sync, &["sb"]).await;
        assert_eq!(host.calls().len(), 2);
        go(&sync, &host, &all, &all, Some(at.clone()), None, &[]);
        settled(&sync, &["sb"]).await;
        assert_eq!(host.calls().len(), 2, "an error waits as a skip does");
    }

    #[tokio::test]
    async fn the_latest_picture_wins_one_call_at_a_time() {
        let data = data("latest");
        let (a, b) = (keep(&data, JPEG), keep(&data, PNG));
        let sync = ProfileSync::open(&data);
        let host = StandIn::setting(&["ph"]);
        let hold = Arc::new(tokio::sync::Notify::new());
        *locked(&host.hold) = Some(hold.clone());
        let all = names(&["ph"]);
        go(&sync, &host, &all, &all, Some(a.clone()), None, &[]);
        for _ in 0..200 {
            if !host.calls().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        // While a's call is out: b, then none, then b again. Only the last
        // is sent, once a's call ends.
        go(&sync, &host, &all, &all, Some(b.clone()), None, &[]);
        go(&sync, &host, &all, &all, None, None, &[]);
        go(&sync, &host, &all, &all, Some(b.clone()), None, &[]);
        assert_eq!(host.calls().len(), 1, "one call at a time");
        *locked(&host.hold) = None;
        hold.notify_one();
        settled(&sync, &["ph"]).await;
        let sent: Vec<Option<String>> = host.calls().into_iter().map(|(_, photo, _, _)| photo.sha256).collect();
        assert_eq!(sent, vec![Some(a), Some(b.clone())]);
        assert_eq!(sync.entry("ph").unwrap().applied, Some(b));
    }

    #[tokio::test]
    async fn a_channel_the_record_no_longer_has_is_forgotten() {
        let data = data("forget");
        let at = keep(&data, JPEG);
        let sync = ProfileSync::open(&data);
        let host = StandIn::setting(&["tg"]);
        go(&sync, &host, &names(&["tg"]), &names(&["tg"]), Some(at.clone()), None, &[]);
        settled(&sync, &["tg"]).await;
        assert!(sync.entry("tg").is_some());
        go(&sync, &host, &[], &[], Some(at), None, &[]);
        assert_eq!(sync.entry("tg"), None);
        let ledger: Value = serde_json::from_slice(&std::fs::read(data.join(LEDGER)).unwrap()).unwrap();
        assert_eq!(ledger["channels"], serde_json::json!({}));
    }

    #[tokio::test]
    async fn a_ledger_that_cannot_be_read_starts_afresh_and_clears_nothing() {
        let data = data("garbled");
        std::fs::write(data.join(LEDGER), b"{ not json").unwrap();
        let sync = ProfileSync::open(&data);
        let host = StandIn::setting(&["tg"]);
        go(&sync, &host, &names(&["tg"]), &names(&["tg"]), None, None, &[]);
        settled(&sync, &["tg"]).await;
        assert!(host.calls().is_empty());
    }

    fn on(sync: &ProfileSync, host: &Arc<StandIn>, channel: &str, account: &str, picture: Option<String>, restarted: bool) {
        let all = names(&[channel]);
        let accounts = BTreeMap::from([(channel.to_owned(), account.to_owned())]);
        sync.sync(host.clone(), &all, &all, &accounts, Wanted { picture, name: None }, if restarted { &all } else { &[] });
    }

    #[test]
    fn an_entry_of_another_account_is_no_entry() {
        let applied = Entry { account: Some("bot-1".into()), applied: Some("sha256:a".into()), failed: None };
        assert_eq!(plan(Some(&applied), Some("bot-1"), Some("sha256:a")), None);
        assert_eq!(plan(Some(&applied), Some("bot-2"), Some("sha256:a")), Some(Some("sha256:a".into())), "a new bot is given it");
        assert_eq!(plan(Some(&applied), Some("bot-2"), None), None, "and is never cleared");
    }

    #[tokio::test]
    async fn another_bot_or_line_under_the_same_name_is_given_the_picture_once() {
        let data = data("account");
        let at = keep(&data, JPEG);
        let sync = ProfileSync::open(&data);
        let host = StandIn::setting(&["tg"]);
        on(&sync, &host, "tg", "bot-1", Some(at.clone()), false);
        settled(&sync, &["tg"]).await;
        assert_eq!(sync.entry("tg"), Some(Entry { account: Some("bot-1".into()), applied: Some(at.clone()), failed: None }));
        // Started again on the same account, by the hub too: nothing.
        let again = ProfileSync::open(&data);
        on(&again, &host, "tg", "bot-1", Some(at.clone()), true);
        settled(&again, &["tg"]).await;
        assert_eq!(host.calls().len(), 1, "an unchanged restart uploads nothing");
        // Another bot's token under the same channel: given it once.
        on(&again, &host, "tg", "bot-2", Some(at.clone()), true);
        settled(&again, &["tg"]).await;
        on(&again, &host, "tg", "bot-2", Some(at.clone()), false);
        settled(&again, &["tg"]).await;
        assert_eq!(host.calls().len(), 2);
        assert_eq!(again.entry("tg").unwrap().account.as_deref(), Some("bot-2"));
        // A third bot while no picture is set: its own avatar stays.
        on(&again, &host, "tg", "bot-3", None, true);
        settled(&again, &["tg"]).await;
        assert_eq!(host.calls().len(), 2, "a new account with no picture is never cleared");
    }

    #[tokio::test]
    async fn a_hub_started_again_tries_what_failed_once_and_asks_nothing_of_the_rest() {
        let data = data("hub-restart");
        let at = keep(&data, JPEG);
        let host = StandIn::setting(&["lq", "tg"]);
        let all = names(&["lq", "tg"]);
        {
            let sync = ProfileSync::open(&data);
            go(&sync, &host, &names(&["tg"]), &all, Some(at.clone()), None, &[]);
            settled(&sync, &["tg"]).await;
            *locked(&host.answer) = Some(Err("Linq's write limit (4004)".into()));
            go(&sync, &host, &names(&["lq"]), &all, Some(at.clone()), None, &[]);
            settled(&sync, &["lq"]).await;
            assert!(sync.entry("lq").unwrap().failed.is_some());
        }
        assert_eq!(host.calls().len(), 2);
        *locked(&host.answer) = None;
        // The hub's start: every channel it started is started again.
        let again = ProfileSync::open(&data);
        go(&again, &host, &all, &all, Some(at.clone()), None, &all);
        settled(&again, &["lq", "tg"]).await;
        let calls = host.calls();
        assert_eq!(calls.len(), 3, "only the one that failed is asked: {calls:?}");
        assert_eq!(calls[2].0, "lq");
        assert_eq!(again.entry("lq").unwrap().applied.as_deref(), Some(at.as_str()));
    }

    #[tokio::test]
    async fn a_restart_while_a_call_is_out_tries_again_once_it_ends() {
        let data = data("busy-restart");
        let at = keep(&data, JPEG);
        let sync = ProfileSync::open(&data);
        let host = StandIn::setting(&["lq"]);
        let hold = Arc::new(tokio::sync::Notify::new());
        *locked(&host.hold) = Some(hold.clone());
        locked(&host.queue).push_back(Err("the plugin's process ended".into()));
        let all = names(&["lq"]);
        go(&sync, &host, &all, &all, Some(at.clone()), None, &[]);
        for _ in 0..200 {
            if !host.calls().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        // Started again while its call is out; the call then ends failed.
        go(&sync, &host, &all, &all, Some(at.clone()), None, &all);
        *locked(&host.hold) = None;
        hold.notify_one();
        settled(&sync, &["lq"]).await;
        assert_eq!(host.calls().len(), 2, "tried once more, not kept as failed");
        assert_eq!(sync.entry("lq"), Some(Entry { account: None, applied: Some(at.clone()), failed: None }));
        // Once only: a second failure is kept.
        let other = keep(&data, PNG);
        *locked(&host.answer) = Some(Err("down".into()));
        go(&sync, &host, &all, &all, Some(other.clone()), None, &[]);
        settled(&sync, &["lq"]).await;
        assert_eq!(host.calls().len(), 3);
        assert_eq!(sync.entry("lq").unwrap().failed, Some(Failed { picture: Some(other) }));
    }

    #[tokio::test]
    async fn a_channel_forgotten_while_its_call_is_out_is_not_written_back() {
        let data = data("forgotten");
        let at = keep(&data, JPEG);
        let sync = ProfileSync::open(&data);
        let host = StandIn::setting(&["tg"]);
        let hold = Arc::new(tokio::sync::Notify::new());
        *locked(&host.hold) = Some(hold.clone());
        go(&sync, &host, &names(&["tg"]), &names(&["tg"]), Some(at.clone()), None, &[]);
        for _ in 0..200 {
            if !host.calls().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        go(&sync, &host, &[], &[], Some(at), None, &[]);
        *locked(&host.hold) = None;
        hold.notify_one();
        settled(&sync, &["tg"]).await;
        assert_eq!(sync.entry("tg"), None);
        // Nothing was kept of it: no ledger written, or one with no channel.
        if let Ok(bytes) = std::fs::read(data.join(LEDGER)) {
            let ledger: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(ledger["channels"], serde_json::json!({}));
        }
    }

    #[test]
    fn a_picture_is_staged_new_never_through_a_link_and_removed_when_dropped() {
        let data = data("stage");
        let dir = data.join("tmp");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("profile-abc.jpg");
        let elsewhere = data.join("elsewhere");
        std::fs::write(&elsewhere, b"keep me").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&elsewhere, &path).unwrap();
        let staged = stage(&dir, &path, JPEG).unwrap();
        assert_eq!(std::fs::read(&elsewhere).unwrap(), b"keep me", "the link is never followed");
        let meta = std::fs::symlink_metadata(&path).unwrap();
        assert!(meta.file_type().is_file());
        assert_eq!(std::fs::read(&path).unwrap(), JPEG);
        drop(staged);
        assert!(!path.exists() && elsewhere.exists());
        // A file left behind is replaced, then removed.
        std::fs::write(&path, b"left behind").unwrap();
        drop(stage(&dir, &path, PNG).unwrap());
        assert!(!path.exists());
    }

    #[test]
    fn the_ledger_is_flushed_and_put_in_place_whole() {
        let data = data("persist");
        let sync = ProfileSync::open(&data);
        let mut ledger = Ledger::default();
        ledger.channels.insert("tg".into(), Entry { account: Some("a".into()), applied: Some("sha256:x".into()), failed: None });
        sync.shared.persist(&ledger);
        assert!(!data.join("channel-profile-sync.json.partial").exists());
        assert_eq!(ProfileSync::open(&data).entry("tg"), ledger.channels.get("tg").cloned());
    }
}
