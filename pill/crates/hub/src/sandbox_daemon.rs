//! Sandbox plugins that stay running (`docs/pill-sandbox-plugin-spec.md`,
//! v1.7 `capabilities.daemon`).
//!
//! A plugin is run once per command ([`crate::sandboxes::call_env`]). One
//! that says it takes a daemon is started once instead, as
//! `pill-sandbox-<name> daemon`, and asked over its stdin, a JSON line per
//! request, many at once, so the connections it holds to its provider are
//! made once.
//!
//! - **One per provider**, by its id, its program and the secret it is given
//!   ([`Key`]): a changed secret or program ends the old one, once what it was
//!   asked is answered, and starts another. A program upgraded in place is
//!   seen by its file ([`Stamp`]). One nobody asks anything is let go.
//! - **Held to what a command is.** It is given the same environment, in a
//!   process group of its own, killed with it. Every answer is read as a
//!   command's output is ([`crate::sandboxes::read_answer`]): any secret it
//!   was given is redacted, and an answer that held one is dropped.
//! - **Never what a provider hangs on.** One that does not start, or keeps
//!   ending, is passed over for a while (longer each time), and its commands
//!   are run one by one as a v1 plugin's are. What was asked of one that ended
//!   before it answered is run so too, but for what may not be done twice
//!   ([`may_ask_again`]).
//! - **Nothing asked is left behind.** What its caller lets go of, or that
//!   runs out of time, is cancelled there. A sandbox made for a `create` let
//!   go of is destroyed.
//!
//! What a call says is the same either way ([`call`]), so nothing that reads
//! a plugin's answer knows which it was. A heavy job is given its provider's
//! program and secret alone (`crate::sandboxes::JobRun`), so the daemon is
//! found by those ([`ROUTES`]).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant, SystemTime};

use serde_json::{json, Map, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot};

use crate::sandboxes::{self, Called, Described, Group, TarUpload, OUTPUT_MOST, TIMEOUT_VAR, TTL_VAR};

/// The longest line either side writes, its line break left out (as
/// `pill_sandbox_sdk::DAEMON_MAX_LINE_BYTES`): 4 MiB of stdout and of stderr
/// in base64, with room to spare.
pub(crate) const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;
/// How long a request let go of may take to be answered all the same, before
/// it is forgotten.
const SETTLE_WITHIN: Duration = Duration::from_secs(60);
/// How long a daemon whose stdout ended may take to exit by itself.
const EXIT_WITHIN: Duration = Duration::from_millis(500);
/// The longest a daemon that keeps failing is passed over for.
const PASSED_OVER_MOST: Duration = Duration::from_secs(300);
/// The most of one line of a daemon's stderr read, of it logged, and how many
/// lines are logged a minute.
const STDERR_LINE_MOST: usize = 16 * 1024;
const STDERR_SHOWN_MOST: usize = 400;
const STDERR_LINES_A_MINUTE: u32 = 20;

/// How long each thing a daemon does may take.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Times {
    /// From its start to its `ready` line.
    pub ready: Duration,
    /// From a request's cancel to its answer.
    pub grace: Duration,
    /// How long one that left a cancel unanswered has to answer a `ping`.
    pub ping: Duration,
    /// How long one that failed is passed over at first, doubled each time.
    pub pass_over: Duration,
    /// How long one must have run for its end not to count as failing again.
    pub steady: Duration,
    /// How long one nobody asks anything is kept.
    pub idle: Duration,
}

impl Default for Times {
    fn default() -> Times {
        Times { ready: Duration::from_secs(5), grace: Duration::from_secs(3), ping: Duration::from_secs(10), pass_over: Duration::from_secs(5), steady: Duration::from_secs(60), idle: Duration::from_secs(10 * 60) }
    }
}

/// What a provider's plugin said it takes of v1.7.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Takes {
    pub daemon: bool,
    pub upload_tar: bool,
}

impl Takes {
    pub(crate) fn of(described: &Described) -> Takes {
        Takes { daemon: described.daemon, upload_tar: described.upload_tar }
    }
}

fn held<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Whose daemon one is: its provider, its program, and what of a secret it
/// is given, as a hash.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Key {
    provider: String,
    program: PathBuf,
    secrets: [u8; 32],
}

impl Key {
    fn of(provider: &str, program: &Path, secrets: &[(String, String)]) -> Key {
        use sha2::Digest;
        let mut digest = sha2::Sha256::new();
        for part in secrets.iter().flat_map(|(name, value)| [name, value]) {
            digest.update((part.len() as u64).to_le_bytes());
            digest.update(part.as_bytes());
        }
        Key { provider: provider.to_owned(), program: program.to_path_buf(), secrets: digest.finalize().into() }
    }
}

/// A program's file as it was when a daemon was started from it: another is
/// a plugin upgraded in place.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Stamp(Option<(u64, Option<SystemTime>)>);

impl Stamp {
    fn of(program: &Path) -> Stamp {
        Stamp(std::fs::metadata(program).ok().map(|meta| (meta.len(), meta.modified().ok())))
    }
}

/// How a provider's plugin is asked now ([`DaemonPool::note`]), by whose it
/// is, for every [`DaemonPool`] of this process: a job knows its provider's
/// program and secret, never the pool. One given an older secret than its
/// provider has now finds none, and runs its commands one by one.
static ROUTES: LazyLock<Mutex<HashMap<Key, Route>>> = LazyLock::new(Mutex::default);

struct Route {
    pool: Weak<DaemonPool>,
    takes: Takes,
}

/// The daemons of one [`crate::sandboxes::Sandboxes`], ended with it.
#[derive(Default)]
pub(crate) struct DaemonPool {
    each: Mutex<HashMap<Key, Arc<Keeper>>>,
    times: Times,
}

impl DaemonPool {
    #[cfg(test)]
    pub(crate) fn with_times(times: Times) -> DaemonPool {
        DaemonPool { times, ..DaemonPool::default() }
    }

    /// Notes what a provider's plugin takes, and the secret it is given now.
    /// A daemon of the same provider with another program or secret is let
    /// go, as is one of a plugin that says it takes none any more.
    pub(crate) fn note(self: &Arc<Self>, provider: &str, program: &Path, secrets: &[(String, String)], takes: Takes) {
        let key = Key::of(provider, program, secrets);
        let ours = Arc::downgrade(self);
        {
            let mut routes = held(&ROUTES);
            routes.retain(|k, route| route.pool.strong_count() > 0 && (k.provider != provider || *k == key || !route.pool.ptr_eq(&ours)));
            routes.insert(key.clone(), Route { pool: ours, takes });
        }
        // Ended only once the lock is let go.
        let _gone: Vec<Arc<Keeper>> = {
            let mut each = held(&self.each);
            let old: Vec<Key> = each.keys().filter(|k| k.provider == provider && (**k != key || !takes.daemon)).cloned().collect();
            old.iter().filter_map(|k| each.remove(k)).collect()
        };
    }

    fn keeper(&self, key: Key) -> Arc<Keeper> {
        held(&self.each).entry(key).or_insert_with(|| Arc::new(Keeper { times: self.times, now: tokio::sync::Mutex::default() })).clone()
    }
}

/// What a provider's plugin takes, as last noted ([`DaemonPool::note`]):
/// nothing of v1.7 where nothing was.
pub(crate) fn takes(provider: &str, program: &Path, secrets: &[(String, String)]) -> Takes {
    let key = Key::of(provider, program, secrets);
    held(&ROUTES).get(&key).filter(|route| route.pool.strong_count() > 0).map(|route| route.takes).unwrap_or_default()
}

/// The keeper of a provider's daemon, where its plugin takes one.
fn keeper_of(provider: &str, program: &Path, secrets: &[(String, String)]) -> Option<Arc<Keeper>> {
    let key = Key::of(provider, program, secrets);
    let pool = held(&ROUTES).get(&key).filter(|route| route.takes.daemon)?.pool.upgrade()?;
    Some(pool.keeper(key))
}

/// Keeps one provider's daemon: starts it when it is first asked something,
/// again when it ended, and not at all for a while when it keeps failing.
struct Keeper {
    times: Times,
    now: tokio::sync::Mutex<Kept>,
}

#[derive(Default)]
struct Kept {
    daemon: Option<Arc<Daemon>>,
    /// How often in a row it did not start, or ended soon after.
    failed: u32,
    /// Not started before then.
    again_at: Option<Instant>,
}

impl Kept {
    /// Counts a failure: passed over from now, longer each time.
    fn pass_over(&mut self, times: &Times) {
        self.failed = self.failed.saturating_add(1);
        let wait = times.pass_over.saturating_mul(1u32 << (self.failed - 1).min(16)).min(PASSED_OVER_MOST);
        self.again_at = Some(Instant::now() + wait);
    }
}

impl Keeper {
    /// Its daemon, started now if there is none; none while it is passed
    /// over. Whoever asks while it starts waits for the same one.
    async fn daemon(self: &Arc<Self>, program: &Path, secrets: &[(String, String)]) -> Option<Arc<Daemon>> {
        let mut now = self.now.lock().await;
        if let Some(daemon) = now.daemon.take() {
            let ended = daemon.asked.ended();
            if ended.is_none() && daemon.stamp == Stamp::of(program) {
                now.daemon = Some(daemon.clone());
                return Some(daemon);
            }
            if let Some(why) = ended {
                eprintln!("pill-hub: {}'s daemon {why}", program.display());
                if daemon.born.elapsed() >= self.times.steady {
                    now.failed = 0;
                }
                // The first time, another is started at once.
                if now.failed == 0 {
                    now.failed = 1;
                } else {
                    now.pass_over(&self.times);
                }
            }
        }
        if now.again_at.is_some_and(|at| Instant::now() < at) {
            return None;
        }
        match Daemon::start(program, secrets, self.times).await {
            Ok(daemon) => {
                now.again_at = None;
                now.daemon = Some(daemon.clone());
                tokio::spawn(let_go_idle(Arc::downgrade(self), Arc::downgrade(&daemon), self.times.idle));
                Some(daemon)
            }
            Err(why) => {
                now.pass_over(&self.times);
                eprintln!("pill-hub: {}'s daemon {why}; its commands are run one by one meanwhile", program.display());
                None
            }
        }
    }
}

/// Lets go of a daemon nobody asked anything for `idle` (its provider was
/// removed, say): it is started again when it is.
async fn let_go_idle(keeper: Weak<Keeper>, daemon: Weak<Daemon>, idle: Duration) {
    loop {
        tokio::time::sleep(idle / 4).await;
        let Some(keeper) = keeper.upgrade() else { return };
        let mut now = keeper.now.lock().await;
        let Some(kept) = now.daemon.as_ref().filter(|kept| std::ptr::eq(Arc::as_ptr(kept), daemon.as_ptr())) else { return };
        // Held by its keeper alone: nothing asked of it is under way.
        if Arc::strong_count(kept) == 1 && held(&kept.used).elapsed() >= idle {
            now.daemon = None;
            return;
        }
    }
}

/// A task ended as this is dropped.
struct Task(tokio::task::JoinHandle<()>);

impl Drop for Task {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// One answer, and whether it held a secret (redacted from it).
struct Frame {
    said: Value,
    leaked: bool,
}

/// Why a request came to no answer.
#[derive(Debug, PartialEq, Eq)]
enum Missed {
    /// It was never given to the daemon.
    Unsent,
    /// The daemon ended first: it may have been done, or not.
    Lost,
    TimedOut,
}

/// What a daemon was asked and has not answered, each to be told once.
#[derive(Default)]
struct Asked {
    now: Mutex<AskedNow>,
}

#[derive(Default)]
struct AskedNow {
    each: HashMap<u64, oneshot::Sender<Frame>>,
    /// Why the daemon answers nothing any more.
    ended: Option<String>,
}

impl Asked {
    fn ended(&self) -> Option<String> {
        held(&self.now).ended.clone()
    }

    /// The daemon ended: whoever waits is told (their sender is dropped).
    fn end(&self, why: String) {
        let mut now = held(&self.now);
        now.ended.get_or_insert(why);
        now.each.clear();
    }

    /// Reads a line of its stdout. Only a request's one answer is anything:
    /// an answer to none (or a second one), a frame that ends nothing (the
    /// `stream` frames kept for later versions) and a line that is no frame
    /// are passed over.
    fn hear(&self, line: &[u8], hidden: &[&str]) {
        let text = String::from_utf8_lossy(line);
        let Ok(mut said) = serde_json::from_str::<Value>(&text) else { return };
        let (Some(id), true) = (said["id"].as_u64(), said["ok"].is_boolean()) else { return };
        let Some(to) = held(&self.now).each.remove(&id) else { return };
        // Written plainly, or another way in JSON (`\u…`).
        let leaked = hidden.iter().any(|s| text.contains(s)) | sandboxes::scrub(&mut said, hidden);
        let _ = to.send(Frame { said, leaked });
    }
}

/// A line of a daemon's stdout.
enum Line {
    Whole(Vec<u8>),
    /// Longer than [`MAX_LINE_BYTES`].
    TooLong,
    /// Its stdout ended; a line it cut short is none.
    End,
}

async fn next_line<R: AsyncBufRead + Unpin>(from: &mut R, most: usize) -> Line {
    let mut line = Vec::new();
    loop {
        let got = match from.fill_buf().await {
            Ok(got) if !got.is_empty() => got,
            _ => return Line::End,
        };
        let end = got.iter().position(|b| *b == b'\n');
        let part = &got[..end.unwrap_or(got.len())];
        if line.len() + part.len() > most {
            return Line::TooLong;
        }
        line.extend_from_slice(part);
        let read = part.len() + usize::from(end.is_some());
        from.consume(read);
        if end.is_some() {
            return Line::Whole(line);
        }
    }
}

/// Logs what a daemon says on its stderr, no secret in it, and keeps its
/// last line in `last`. It belongs to no request, so none is dropped for it.
async fn hear_stderr(from: tokio::process::ChildStderr, shown: String, hidden: Vec<String>, last: Arc<Mutex<String>>) {
    // A secret of many lines comes a line at a time here.
    let mut hidden = hidden;
    let parts: Vec<String> = hidden.iter().filter(|s| s.contains('\n')).flat_map(|s| s.lines()).map(str::trim).filter(|l| l.len() >= 8).map(str::to_owned).collect();
    hidden.extend(parts);
    let hidden = sandboxes::looked_for(&hidden);
    let mut from = BufReader::new(from);
    let (mut line, mut since, mut said) = (Vec::new(), Instant::now(), 0u32);
    loop {
        let (read, whole) = match from.fill_buf().await {
            Ok(got) if !got.is_empty() => {
                let end = got.iter().position(|b| *b == b'\n');
                let part = &got[..end.unwrap_or(got.len())];
                let room = STDERR_LINE_MOST.saturating_sub(line.len());
                line.extend_from_slice(&part[..part.len().min(room)]);
                (part.len() + usize::from(end.is_some()), end.is_some())
            }
            _ => (0, true),
        };
        from.consume(read);
        if whole {
            let text = sandboxes::redact_token(&sandboxes::redact(&String::from_utf8_lossy(&line), &hidden));
            line.clear();
            let text: String = pill_proto::places::escape_unseen_line(text.trim()).chars().take(STDERR_SHOWN_MOST).collect();
            if !text.is_empty() {
                if since.elapsed() >= Duration::from_secs(60) {
                    (since, said) = (Instant::now(), 0);
                }
                said = said.saturating_add(1);
                if said <= STDERR_LINES_A_MINUTE {
                    eprintln!("pill-hub: {shown}'s daemon: {text}");
                }
                *held(&last) = text;
            }
        }
        if read == 0 {
            return;
        }
    }
}

/// A plugin that runs, and what it was asked. Its process group is killed
/// as it is dropped: its keeper let it go, and nothing asked is under way.
struct Daemon {
    program: PathBuf,
    secrets: Vec<(String, String)>,
    /// Its lines on their way to its stdin.
    to: mpsc::UnboundedSender<Vec<u8>>,
    asked: Arc<Asked>,
    next: AtomicU64,
    stamp: Stamp,
    born: Instant,
    /// When it was last asked something, or answered.
    used: Mutex<Instant>,
    times: Times,
    /// Whether it is being asked if it still answers at all.
    pinged: AtomicBool,
    group: Arc<Mutex<Group>>,
    _tasks: [Task; 3],
}

impl Drop for Daemon {
    fn drop(&mut self) {
        held(&self.group).kill();
    }
}

impl Daemon {
    /// Starts a plugin's daemon and waits for its `ready` line. Why it did
    /// not start, no secret in it, otherwise: nothing of it is left running.
    async fn start(program: &Path, secrets: &[(String, String)], times: Times) -> Result<Arc<Daemon>, String> {
        let stamp = Stamp::of(program);
        let (mut child, group) = sandboxes::start_plugin(program, &["daemon"], secrets, &[], true).await?;
        let group = Arc::new(Mutex::new(group));
        let hidden = sandboxes::hidden_values(secrets);
        let (Some(mut stdin), Some(stdout), Some(stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else { return Err("could not be asked anything".into()) };
        let last = Arc::new(Mutex::new(String::new()));
        let mut erring = Task(tokio::spawn(hear_stderr(stderr, program.display().to_string(), hidden.clone(), last.clone())));
        let mut stdout = BufReader::with_capacity(64 * 1024, stdout);
        let first = match tokio::time::timeout(times.ready, next_line(&mut stdout, MAX_LINE_BYTES)).await {
            Ok(Line::Whole(line)) => sandboxes::read_answer(&line, b"", Some(0), &sandboxes::looked_for(&hidden)),
            Ok(Line::TooLong) => return Err("printed no `ready` line".into()),
            Ok(Line::End) => {
                let exited = tokio::time::timeout(EXIT_WITHIN, child.wait()).await.ok().and_then(Result::ok).and_then(|status| status.code());
                held(&group).kill();
                let _ = tokio::time::timeout(EXIT_WITHIN, &mut erring.0).await;
                let why = Some(held(&last).clone()).filter(|l| !l.is_empty()).map(|l| format!(": {l}")).unwrap_or_default();
                return Err(format!("ended before it was ready ({}){why}", exited.map_or_else(|| "stopped".to_owned(), |code| format!("exited {code}"))));
            }
            Err(_) => return Err(format!("was not ready within {} s", times.ready.as_secs_f32())),
        };
        if first.leaked {
            return Err("printed its secret".into());
        }
        if first.out["ready"] != true || first.out["api"].as_u64() != Some(1) {
            // One that fails may say why as a command does.
            let why = first.out["error"]["message"].as_str().map(|m| format!(": {}", pill_proto::places::escape_unseen_line(&sandboxes::redact_token(m)))).unwrap_or_default();
            return Err(format!("did not say it is ready for the Pill Sandbox Plugin API 1{why}"));
        }

        let (to, mut lines) = mpsc::unbounded_channel::<Vec<u8>>();
        let writing = Task(tokio::spawn(async move {
            while let Some(line) = lines.recv().await {
                if stdin.write_all(&line).await.is_err() || stdin.flush().await.is_err() {
                    // Closed: it ends, and its stdout says so.
                    return;
                }
            }
        }));
        let asked = Arc::new(Asked::default());
        let reading = Task(tokio::spawn({
            let (asked, group) = (asked.clone(), group.clone());
            async move {
                let hidden = sandboxes::looked_for(&hidden);
                let too_long = loop {
                    match next_line(&mut stdout, MAX_LINE_BYTES).await {
                        Line::Whole(line) => asked.hear(&line, &hidden),
                        Line::TooLong => break true,
                        Line::End => break false,
                    }
                };
                if too_long {
                    held(&group).kill();
                    asked.end(format!("printed a line longer than {} MiB", MAX_LINE_BYTES / (1024 * 1024)));
                }
                let exited = tokio::time::timeout(EXIT_WITHIN, child.wait()).await.ok().and_then(Result::ok);
                // It, or what it started, may still run: none is left.
                held(&group).kill();
                let exited = match exited {
                    Some(status) => Some(status),
                    None => child.wait().await.ok(),
                };
                asked.end(exited.and_then(|status| status.code()).map_or_else(|| "was stopped".to_owned(), |code| format!("exited {code}")));
            }
        }));
        let now = Instant::now();
        Ok(Arc::new(Daemon {
            program: program.to_path_buf(),
            secrets: secrets.to_vec(),
            to,
            asked,
            next: AtomicU64::new(1),
            stamp,
            born: now,
            used: Mutex::new(now),
            times,
            pinged: AtomicBool::new(false),
            group,
            _tasks: [erring, writing, reading],
        }))
    }

    /// Writes a request: its id, and where its answer comes. None where it
    /// ended already, or the request is longer than a line may be.
    fn write(&self, method: &str, params: Value, told: Duration) -> Option<(u64, oneshot::Receiver<Frame>)> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let told = u64::try_from(told.as_millis()).unwrap_or(u64::MAX);
        let mut line = serde_json::to_vec(&json!({ "id": id, "method": method, "params": params, "timeout_ms": told })).ok()?;
        if line.len() > MAX_LINE_BYTES {
            return None;
        }
        line.push(b'\n');
        let (tell, told) = oneshot::channel();
        {
            let mut now = held(&self.asked.now);
            if now.ended.is_some() {
                return None;
            }
            now.each.insert(id, tell);
        }
        if self.to.send(line).is_err() {
            held(&self.asked.now).each.remove(&id);
            return None;
        }
        *held(&self.used) = Instant::now();
        Some((id, told))
    }

    fn cancel(&self, id: u64) {
        let mut line = json!({ "method": "cancel", "params": { "id": id } }).to_string().into_bytes();
        line.push(b'\n');
        let _ = self.to.send(line);
    }

    /// Asks one thing, told `told` as its time, and waits `within` for its
    /// answer. Past that it is cancelled, and an answer that comes of it
    /// then (a sandbox made after all) is its answer. `keep` is held until
    /// it is answered, whoever still waits for it.
    async fn ask(self: &Arc<Self>, method: &'static str, params: Value, told: Duration, within: Duration, keep: Option<Arc<Staged>>) -> Result<Frame, Missed> {
        let (id, answer) = self.write(method, params, told).ok_or(Missed::Unsent)?;
        let mut waits = Waits { daemon: self.clone(), id, method, answer: Some(answer), cancelled: false, keep };
        if let Ok(came) = tokio::time::timeout(within, waits.answered()).await {
            return came.ok_or(Missed::Lost);
        }
        waits.cancelled = true;
        self.cancel(id);
        match tokio::time::timeout(self.times.grace, waits.answered()).await {
            Ok(Some(frame)) if frame.said["ok"] == false && frame.said["error"]["code"] == "cancelled" => Err(Missed::TimedOut),
            Ok(came) => came.ok_or(Missed::Lost),
            Err(_) => {
                self.check();
                Err(Missed::TimedOut)
            }
        }
    }

    /// It left a cancelled request unanswered: asked whether it answers
    /// anything, and ended if not, so the next to ask starts another.
    fn check(self: &Arc<Self>) {
        if self.pinged.swap(true, Ordering::Relaxed) {
            return;
        }
        let daemon = self.clone();
        tokio::spawn(async move {
            if let Some((id, answer)) = daemon.write("ping", json!({}), daemon.times.ping) {
                if tokio::time::timeout(daemon.times.ping, answer).await.is_err() {
                    held(&daemon.asked.now).each.remove(&id);
                    held(&daemon.group).kill();
                    daemon.asked.end("answers nothing any more".into());
                }
            }
            daemon.pinged.store(false, Ordering::Relaxed);
        });
    }
}

/// A request waited for. Let go of before its answer, it is cancelled, and
/// what came of it seen to ([`settle`]).
struct Waits {
    daemon: Arc<Daemon>,
    id: u64,
    method: &'static str,
    answer: Option<oneshot::Receiver<Frame>>,
    cancelled: bool,
    keep: Option<Arc<Staged>>,
}

impl Waits {
    /// Its answer; none when the daemon ended first.
    async fn answered(&mut self) -> Option<Frame> {
        let came = self.answer.as_mut()?.await.ok();
        self.answer = None;
        *held(&self.daemon.used) = Instant::now();
        came
    }
}

impl Drop for Waits {
    fn drop(&mut self) {
        let Some(answer) = self.answer.take() else { return };
        if !self.cancelled {
            self.daemon.cancel(self.id);
        }
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(settle(self.daemon.clone(), self.id, self.method, answer, self.keep.take()));
        }
    }
}

/// Waits for the answer of a request nobody waits for any more, holding what
/// it was given until then. A sandbox its `create` made is destroyed:
/// nothing else knows of it.
async fn settle(daemon: Arc<Daemon>, id: u64, method: &'static str, answer: oneshot::Receiver<Frame>, keep: Option<Arc<Staged>>) {
    let came = tokio::time::timeout(SETTLE_WITHIN, answer).await;
    drop(keep);
    let Ok(came) = came else {
        held(&daemon.asked.now).each.remove(&id);
        return;
    };
    let Some(frame) = came.ok().filter(|frame| method == "create" && frame.said["ok"] == true) else { return };
    let Some(sandbox) = frame.said["result"]["id"].as_str().and_then(|id| sandboxes::sandbox_id(id).ok()) else { return };
    let gone = sandboxes::call(&daemon.program, &["destroy", "--", sandbox], &daemon.secrets, Duration::from_secs(30)).await.and_then(|called| sandboxes::answer_err(called, "destroy").map_err(|e| e.message));
    if let Err(why) = gone {
        eprintln!("pill-hub: sandbox {sandbox}, made by {} as its `create` was let go of, could not be destroyed: {}", daemon.program.display(), sandboxes::redact_token(&why));
    }
}

/// An archive put beside its own for one upload, removed as this is
/// dropped: a daemon may still read it after its caller let the upload go
/// (and removed its own).
pub(crate) struct Staged(PathBuf);

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

impl Staged {
    /// Another name of the same file, or a copy where there can be none.
    async fn of(archive: &Path) -> std::io::Result<Staged> {
        static N: AtomicU64 = AtomicU64::new(0);
        // Its own name first: what sweeps the folder of archives left behind
        // takes this one too.
        let mut name = archive.file_name().unwrap_or_default().to_owned();
        name.push(format!(".{}-{}.staged", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        let (from, to) = (archive.to_path_buf(), archive.with_file_name(name));
        let staged = tokio::task::spawn_blocking(move || {
            if std::fs::hard_link(&from, &to).is_ok() {
                return Ok(Staged(to));
            }
            let staged = Staged(to);
            std::fs::copy(&from, &staged.0).map(|_| staged)
        });
        staged.await.map_err(std::io::Error::other)?
    }
}

/// A command as a daemon is asked it, from the arguments (and variables) a
/// v1 plugin is given for it, so the two never say different things: the
/// method is the command, and each option a parameter of its name, with `_`
/// for `-`. None for a command a daemon has no method for.
fn request(args: &[&str], plain: &[(&str, String)], stdin: Option<&[u8]>) -> Option<(&'static str, Value)> {
    let sandbox = |id: &str| json!({ "sandbox_id": id });
    Some(match args {
        ["create", options @ ..] => ("create", Value::Object(options_said(options)?)),
        ["status", "--", id] => ("status", sandbox(id)),
        ["stop", "--", id] => ("stop", sandbox(id)),
        ["kill", "--", id] => ("kill", sandbox(id)),
        ["destroy", "--", id] => ("destroy", sandbox(id)),
        ["resume", "--", id] => {
            let mut params = sandbox(id);
            if let Some(ttl) = plain.iter().find(|(name, _)| *name == TTL_VAR).and_then(|(_, v)| v.parse::<u64>().ok()) {
                params["ttl_s"] = json!(ttl);
            }
            ("resume", params)
        }
        ["exec", "--", id, command @ ..] => {
            let mut params = json!({ "sandbox_id": id, "command": command });
            if let Some(stdin) = stdin {
                params["stdin_b64"] = Value::String(crate::pictures::base64_encode(stdin));
            }
            ("exec", params)
        }
        ["endpoint", "--", id, options @ ..] => ("endpoint", with_sandbox(id, options)?),
        ["endpoint-revoke", "--", id, options @ ..] => ("endpoint_revoke", with_sandbox(id, options)?),
        ["upload-tar", "--", id, options @ ..] => {
            let mut params = with_sandbox(id, options)?;
            params["source_path"] = params.as_object_mut()?.remove("file")?;
            ("upload_tar", params)
        }
        ["sync", "--to", to, "--", id] => ("sync", json!({ "sandbox_id": id, "to": to })),
        ["count"] => ("count", json!({})),
        ["list", options @ ..] => ("list", Value::Object(options_said(options)?)),
        ["warm", "list", options @ ..] => ("warm_list", Value::Object(options_said(options)?)),
        ["warm", "save", "--name", name, "--", id] => ("warm_save", json!({ "name": name, "sandbox_id": id })),
        ["warm", "delete", "--name", name] => ("warm_delete", json!({ "name": name })),
        ["warm", "delete", "--id", id] => ("warm_delete", json!({ "id": id })),
        _ => return None,
    })
}

fn with_sandbox(id: &str, options: &[&str]) -> Option<Value> {
    let mut params = options_said(options)?;
    params.insert("sandbox_id".into(), json!(id));
    Some(Value::Object(params))
}

/// `--name value` options as parameters: a count as a number, one with no
/// value as true.
fn options_said(options: &[&str]) -> Option<Map<String, Value>> {
    const FLAGS: [&str; 3] = ["--isolated", "--ephemeral", "--public"];
    const COUNTS: [&str; 5] = ["--ttl", "--vcpu", "--ram-gb", "--port", "--endpoint-port"];
    let mut said = Map::new();
    let mut options = options.iter();
    while let Some(option) = options.next() {
        let name = option.strip_prefix("--").filter(|name| !name.is_empty())?.replace('-', "_");
        let value = if FLAGS.contains(option) {
            Value::Bool(true)
        } else {
            let value = options.next()?;
            if COUNTS.contains(option) {
                json!(value.parse::<u64>().ok()?)
            } else {
                json!(value)
            }
        };
        said.insert(name, value);
    }
    Some(said)
}

/// Whether what was asked of a daemon that ended may be asked again: what
/// reads, or leaves the same done twice. Never a `create` or a `warm save`
/// (another made), nor a command run in a sandbox.
fn may_ask_again(method: &str) -> bool {
    matches!(method, "status" | "list" | "count" | "warm_list" | "endpoint" | "endpoint_revoke" | "resume" | "stop" | "kill" | "destroy" | "upload_tar")
}

/// What a v1 plugin exits with, failing with this error code.
fn exit_of(code: &str) -> i32 {
    match code {
        "bad_args" | "invalid_input" | "unknown_command" => 2,
        "unsupported" => 3,
        _ => 1,
    }
}

/// A daemon's answer as the command it stands for would have printed it.
fn as_called(program: &Path, what: &str, method: &str, frame: Frame, hidden: &[&str]) -> Result<Called, String> {
    let Frame { mut said, leaked } = frame;
    let mut called = if said["ok"] == false {
        let error = said["error"].take();
        let code = exit_of(error["code"].as_str().unwrap_or_default());
        sandboxes::read_answer(json!({ "error": error }).to_string().as_bytes(), b"", Some(code), hidden)
    } else if method == "exec" {
        let result = said["result"].take();
        let bad = |field: &str| format!("{} {what}: its daemon gave no usable `{field}`", program.display());
        let code = result["exit_code"].as_i64().and_then(|code| i32::try_from(code).ok()).ok_or_else(|| bad("exit_code"))?;
        let printed = |field: &str| match &result[field] {
            Value::Null => Ok(Vec::new()),
            text => text.as_str().and_then(|text| crate::pictures::base64_decode(text).ok()).ok_or_else(|| bad(field)),
        };
        let (out, mut err) = (printed("stdout_b64")?, printed("stderr_b64")?);
        if out.len() > OUTPUT_MOST {
            return Err(sandboxes::printed_too_much(program, what));
        }
        err.truncate(OUTPUT_MOST);
        sandboxes::read_answer(&out, &err, Some(code), hidden)
    } else {
        sandboxes::read_answer(said["result"].take().to_string().as_bytes(), b"", Some(0), hidden)
    };
    called.leaked |= leaked;
    Ok(called)
}

/// Runs one command of a provider's plugin, as [`sandboxes::call_env`] does
/// and answered the same: by its daemon where the provider keeps one, else
/// by running it.
pub(crate) async fn call(provider: &str, program: &Path, args: &[&str], secrets: &[(String, String)], plain: &[(&str, String)], within: Duration, stdin: Option<Vec<u8>>) -> Result<Called, String> {
    call_holding(provider, program, args, secrets, plain, within, stdin, None).await
}

#[allow(clippy::too_many_arguments)]
async fn call_holding(provider: &str, program: &Path, args: &[&str], secrets: &[(String, String)], plain: &[(&str, String)], within: Duration, stdin: Option<Vec<u8>>, keep: Option<Arc<Staged>>) -> Result<Called, String> {
    let keeper = keeper_of(provider, program, secrets);
    let (Some(keeper), Some((method, params))) = (keeper, request(args, plain, stdin.as_deref())) else {
        return sandboxes::call_env(program, args, secrets, plain, within, stdin).await;
    };
    let what = args.first().copied().unwrap_or("");
    let began = Instant::now();
    let left = || within.saturating_sub(began.elapsed()).max(Duration::from_secs(1));
    // What it is told it has, where that is less than it is waited for.
    let told = plain.iter().find(|(name, _)| *name == TIMEOUT_VAR).and_then(|(_, v)| v.parse().ok()).map_or(within, Duration::from_secs);
    if let Some(daemon) = keeper.daemon(program, secrets).await {
        let hidden = sandboxes::hidden_values(secrets);
        match daemon.ask(method, params, told.min(left()), left(), keep).await {
            Ok(frame) => return as_called(program, what, method, frame, &sandboxes::looked_for(&hidden)),
            Err(Missed::TimedOut) => return Err(sandboxes::unanswered(program, what, within)),
            // Said as a lost answer is ("unexpected eof"): what asked it may
            // try again, where it does so for one.
            Err(Missed::Lost) if !may_ask_again(method) => return Err(format!("{} {what}: its daemon ended before it answered (unexpected eof)", program.display())),
            Err(Missed::Lost | Missed::Unsent) => {}
        }
    }
    // Run once, in what is left of its time, and told so: it answers before
    // the hub stops waiting.
    let left = left();
    let plain: Vec<(&str, String)> = plain.iter().map(|(name, v)| if *name == TIMEOUT_VAR { (*name, told.min(left).as_secs().max(1).to_string()) } else { (*name, v.clone()) }).collect();
    sandboxes::call_env(program, args, secrets, &plain, left, stdin).await
}

/// Runs a plugin's `upload-tar` (v1.7) of an archive, by its daemon where
/// the provider keeps one. The daemon reads a file of its own ([`Staged`]),
/// there until it answers whatever becomes of the caller, or of `tar`'s.
pub(crate) async fn upload_tar(provider: &str, program: &Path, secrets: &[(String, String)], sandbox: &str, tar: &TarUpload<'_>, within: Duration) -> Result<Called, String> {
    let keep = match takes(provider, program, secrets).daemon {
        true => Some(Arc::new(Staged::of(tar.archive).await.map_err(|err| format!("the archive could not be read: {err}"))?)),
        false => None,
    };
    let file = keep.as_ref().map_or(tar.archive, |staged| staged.0.as_path());
    let file = file.to_str().ok_or("the archive's path is not text")?;
    let mut args = vec!["upload-tar", "--", sandbox, "--dest", tar.dest, "--compression", tar.compression.as_str(), "--file", file];
    if let Some(sha256) = tar.sha256 {
        args.extend(["--sha256", sha256]);
    }
    let plain = [(TIMEOUT_VAR, within.as_secs().max(1).to_string())];
    call_holding(provider, program, &args, secrets, &plain, within, None, keep.clone()).await
}

/// Whether a plugin's daemon starts and answers a `ping` (`pill-hub plugin
/// test`): what was wrong otherwise, no secret in it.
pub(crate) async fn check(program: &Path, secrets: &[(String, String)]) -> Result<(), String> {
    let times = Times::default();
    let daemon = Daemon::start(program, secrets, times).await.map_err(|why| format!("it {why}"))?;
    match daemon.ask("ping", json!({}), times.ping, times.ping, None).await {
        Ok(frame) if frame.leaked => Err("it printed its secret".into()),
        Ok(frame) if frame.said["ok"] == true => Ok(()),
        Ok(_) => Err("it refused a `ping`".into()),
        Err(_) => Err("it did not answer a `ping`".into()),
    }
}

#[cfg(all(test, target_os = "linux"))]
pub(crate) mod tests {
    use super::*;
    use crate::sandboxes::{secret_env, TarCompression};

    /// A v1.7 plugin that answers the same run once per command and as a
    /// daemon, its sandboxes folders beside it (`boxes`). Each command run
    /// is noted in `cli`, each daemon started in `started` (its pid), each
    /// request there in `asked`, each cancel in `cancels`, what `create` was
    /// given in `creates`, what it made in `made`, what was destroyed in
    /// `destroyed`, and each archive in `tars`. `describe` says what
    /// `describes` holds beside it, if it is there.
    ///
    /// `exec` runs its command in the sandbox's folder, but `die` (the
    /// program ends at once), `long` (it answers a line longer than any may
    /// be) and `wedge` (nothing is answered from then on). Beside it,
    /// `create-slow` has each `create` take until it is cancelled,
    /// `endpoint-fails` has its address fail, `count-dies` ends the program
    /// at the next `count`, `leaks` has `count` answer with its secret
    /// (`plain`, `escaped` or as an `error`), `no-daemon` has a daemon fail
    /// to start, saying its secret, `tar-slow` has each archive wait until
    /// that is gone, and `tar-says` refuses each with the code it holds.
    pub(crate) const PLUGIN: &str = r##"#!/usr/bin/env python3
import base64, json, os, subprocess, sys, threading, time
here = os.path.dirname(os.path.abspath(__file__))
secret = os.environ.get("PILL_SANDBOX_CREDENTIAL", "")
at = lambda name: os.path.join(here, name)
there = lambda name: os.path.exists(at(name))
box = lambda id: os.path.join(here, "boxes", id)
wedged = threading.Event()
def read(name):
    with open(at(name)) as f: return f.read().strip()
def note(name, text):
    with open(at(name), "a") as f: f.write(str(text) + "\n")
class Fail(Exception):
    def __init__(self, code, message): self.code, self.message = code, message
def describe():
    if there("describes"): return json.loads(read("describes"))
    return {"api": 1, "name": "Lab", "fields": {"active_count": True, "live_sandboxes": True}, "create": ["endpoint_port"], "capabilities": {"endpoint": True, "daemon": True, "upload_tar": True}}
def run(p, cancelled):
    child = subprocess.Popen(p["command"], cwd=box(p["sandbox_id"]), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    got = {}
    reads = threading.Thread(target=lambda: got.update(all=child.communicate(base64.b64decode(p.get("stdin_b64", "")))))
    reads.start()
    while reads.is_alive():
        reads.join(0.01)
        if cancelled.is_set():
            child.kill()
            raise Fail("cancelled", "cancelled")
    out, err = got["all"]
    return {"exit_code": child.returncode, "stdout_b64": base64.b64encode(out).decode(), "stderr_b64": base64.b64encode(err).decode()}
def do(method, p, cancelled):
    if method == "ping": return {}
    if method == "create":
        note("creates", json.dumps(p, sort_keys=True))
        id = "sb-%d-%d" % (os.getpid(), time.monotonic_ns())
        os.makedirs(box(id)); note("made", id)
        while there("create-slow"):
            if cancelled.wait(0.01): return {"id": id, "state": "starting"}
        out = {"id": id, "state": "running"}
        if p.get("endpoint_port"):
            if there("endpoint-fails"): out["endpoint_error"] = {"code": "network", "message": "no way to https://sb.example/?_token=k3y in"}
            else: out["endpoint"] = {"url": "https://sb.example/?_token=k3y", "port": p["endpoint_port"], "public": False}
        return out
    if method == "count":
        if there("count-dies"): os.remove(at("count-dies")); os._exit(7)
        if there("leaks"):
            if read("leaks") == "error": raise Fail("unauthorized", "refused " + secret)
            return {"active": 1, "note": secret}
        return {"active": len(os.listdir(at("boxes")))}
    if method == "list": return {"sandboxes": [{"id": id} for id in sorted(os.listdir(at("boxes")))], "next": None}
    id = p.get("sandbox_id", "")
    if method == "destroy":
        note("destroyed", id); subprocess.run(["rm", "-rf", box(id)])
        return {"id": id, "state": "destroyed"}
    if not os.path.isdir(box(id)): raise Fail("not_found", "no such sandbox")
    if method == "status": return {"id": id, "state": "running"}
    if method == "exec": return run(p, cancelled)
    if method == "upload_tar":
        note("tars", json.dumps(p, sort_keys=True))
        if there("tar-says"): raise Fail(read("tar-says"), "not this one")
        while there("tar-slow"): time.sleep(0.01)
        size = os.path.getsize(p["source_path"])
        os.makedirs(p["dest"], exist_ok=True)
        done = subprocess.run(["tar", "-xof", p["source_path"], "-C", p["dest"]], stderr=subprocess.PIPE)
        note("tars-done", size)
        if done.returncode: raise Fail("bad_archive", done.stderr.decode())
        return {"bytes_uploaded": size, "extract_ms": 5}
    raise Fail("unsupported", "not here")
def daemon():
    note("started", os.getpid())
    if there("no-daemon"):
        print("no key like " + secret, file=sys.stderr); sys.exit(4)
    lock, under_way = threading.Lock(), {}
    def write(line):
        with lock:
            sys.stdout.write(line + "\n"); sys.stdout.flush()
    def answer(asked):
        id, p = asked["id"], asked["params"]
        what = p.get("command", [""])[0]
        if what == "die": os._exit(9)
        if what == "wedge": wedged.set()
        if wedged.is_set(): return
        if what == "long": write(json.dumps({"id": id, "ok": True, "result": "x" * (16 * 1024 * 1024 + 1)})); return
        try: said = {"id": id, "ok": True, "result": do(asked["method"], p, under_way[id])}
        except Fail as f: said = {"id": id, "ok": False, "error": {"code": f.code, "message": f.message}}
        text = json.dumps(said)
        if there("leaks") and read("leaks") == "escaped": text = text.replace(secret, "\\u%04x" % ord(secret[0]) + secret[1:])
        # What is no answer of a request's is passed over.
        write("no frame at all"); write(json.dumps({"id": id, "stream": "stdout", "data_b64": ""}))
        write(text); write(text)
    write(json.dumps({"ready": True, "api": 1, "protocol": "1.7"}))
    for line in sys.stdin:
        asked = json.loads(line)
        if asked["method"] == "cancel":
            note("cancels", asked["params"]["id"])
            if asked["params"]["id"] in under_way: under_way[asked["params"]["id"]].set()
            continue
        note("asked", asked["method"])
        under_way[asked["id"]] = threading.Event()
        threading.Thread(target=answer, args=(asked,), daemon=True).start()
    os._exit(0)
args = sys.argv[1:]
os.makedirs(at("boxes"), exist_ok=True)
if args == ["describe"]: print(json.dumps(describe())); sys.exit(0)
if args == ["daemon"]: daemon()
note("cli", " ".join(args))
if args[0] == "exec":
    os.chdir(box(args[2])); os.execvp(args[3], args[3:])
method = "_".join(args[:2]) if args[0] == "warm" else args[0].replace("-", "_")
p = {}
if "--" in args: p["sandbox_id"] = args[args.index("--") + 1]
for flag, name in [("--dest", "dest"), ("--file", "source_path"), ("--endpoint-port", "endpoint_port"), ("--compression", "compression")]:
    if flag in args: p[name] = args[args.index(flag) + 1]
if "endpoint_port" in p: p["endpoint_port"] = int(p["endpoint_port"])
try: print(json.dumps(do(method, p, threading.Event())))
except Fail as f: print(json.dumps({"error": {"code": f.code, "message": f.message}})); sys.exit(3 if f.code == "unsupported" else 1)
"##;

    const SECRET: &str = "sk-live-0123456789abcdef";
    const SOON: Duration = Duration::from_secs(20);

    /// A plugin in a folder of its own, its provider's name (no other
    /// test's), and the daemons of its hub.
    struct Lab {
        dir: PathBuf,
        plugin: PathBuf,
        provider: String,
        secrets: Vec<(String, String)>,
        pool: Arc<DaemonPool>,
    }

    impl Drop for Lab {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    impl Lab {
        fn new(name: &str, times: Times) -> Lab {
            use std::os::unix::fs::PermissionsExt;
            static N: AtomicU64 = AtomicU64::new(0);
            let provider = format!("sbx-{name}-{}-{}-{}", std::process::id(), crate::now_ms(), N.fetch_add(1, Ordering::Relaxed));
            let dir = std::env::temp_dir().join(&provider);
            std::fs::create_dir_all(dir.join("boxes/sb-1")).unwrap();
            let plugin = dir.join("pill-sandbox-lab");
            std::fs::write(&plugin, PLUGIN).unwrap();
            std::fs::set_permissions(&plugin, std::fs::Permissions::from_mode(0o755)).unwrap();
            let lab = Lab { dir, plugin, provider, secrets: secret_env(&[], SECRET), pool: Arc::new(DaemonPool::with_times(times)) };
            lab.note(Takes { daemon: true, upload_tar: true });
            lab
        }

        fn note(&self, takes: Takes) {
            self.pool.note(&self.provider, &self.plugin, &self.secrets, takes);
        }

        async fn call(&self, args: &[&str], within: Duration, stdin: Option<Vec<u8>>) -> Result<Called, String> {
            call(&self.provider, &self.plugin, args, &self.secrets, &[], within, stdin).await
        }

        async fn sh(&self, line: &str) -> Result<Called, String> {
            self.call(&["exec", "--", "sb-1", "sh", "-c", line], SOON, None).await
        }

        fn put(&self, name: &str, text: &str) {
            std::fs::write(self.dir.join(name), text).unwrap();
        }

        fn lift(&self, name: &str) {
            std::fs::remove_file(self.dir.join(name)).unwrap();
        }

        fn lines(&self, name: &str) -> Vec<String> {
            std::fs::read_to_string(self.dir.join(name)).unwrap_or_default().lines().map(str::to_owned).collect()
        }

        fn pids(&self) -> Vec<i32> {
            self.lines("started").iter().map(|pid| pid.parse().unwrap()).collect()
        }

        /// Files left beside the archives sent.
        fn staged(&self) -> Vec<PathBuf> {
            std::fs::read_dir(&self.dir).unwrap().map(|e| e.unwrap().path()).filter(|p| p.extension().is_some_and(|e| e == "staged")).collect()
        }
    }

    async fn until(what: &str, mut so: impl FnMut() -> bool) {
        let started = Instant::now();
        while !so() {
            assert!(started.elapsed() < SOON, "never: {what}");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    fn runs(pid: i32) -> bool {
        std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| !stat.rsplit(')').next().unwrap_or("").trim_start().starts_with(['Z', 'X']))
    }

    /// Each command is asked of a daemon as v1 spells it, and nothing a
    /// daemon has no method for is.
    #[test]
    fn a_command_is_asked_of_a_daemon_as_it_is_run() {
        let ttl = [(TIMEOUT_VAR, "9".to_owned()), (TTL_VAR, "1800".to_owned())];
        let cases: Vec<(Vec<&str>, &str, Value)> = vec![
            (
                vec!["create", "--image", "default", "--thread", "thr_1", "--ttl", "600", "--isolated", "--ephemeral", "--size", "8", "--vcpu", "2", "--ram-gb", "4", "--endpoint-port", "41932"],
                "create",
                json!({ "image": "default", "thread": "thr_1", "ttl": 600, "isolated": true, "ephemeral": true, "size": "8", "vcpu": 2, "ram_gb": 4, "endpoint_port": 41932 }),
            ),
            (vec!["status", "--", "sb"], "status", json!({ "sandbox_id": "sb" })),
            (vec!["stop", "--", "sb"], "stop", json!({ "sandbox_id": "sb" })),
            (vec!["kill", "--", "sb"], "kill", json!({ "sandbox_id": "sb" })),
            (vec!["destroy", "--", "sb"], "destroy", json!({ "sandbox_id": "sb" })),
            (vec!["resume", "--", "sb"], "resume", json!({ "sandbox_id": "sb", "ttl_s": 1800 })),
            (vec!["exec", "--", "sb", "echo", "--port", "--"], "exec", json!({ "sandbox_id": "sb", "command": ["echo", "--port", "--"], "stdin_b64": "aGk=" })),
            (vec!["endpoint", "--", "sb", "--port", "80"], "endpoint", json!({ "sandbox_id": "sb", "port": 80 })),
            (vec!["endpoint-revoke", "--", "sb", "--port", "80"], "endpoint_revoke", json!({ "sandbox_id": "sb", "port": 80 })),
            (vec!["upload-tar", "--", "sb", "--dest", "/w", "--compression", "gzip", "--file", "/tmp/a"], "upload_tar", json!({ "sandbox_id": "sb", "dest": "/w", "compression": "gzip", "source_path": "/tmp/a" })),
            (vec!["sync", "--to", "/tmp/x", "--", "sb"], "sync", json!({ "sandbox_id": "sb", "to": "/tmp/x" })),
            (vec!["count"], "count", json!({})),
            (vec!["list"], "list", json!({})),
            (vec!["list", "--cursor", "7"], "list", json!({ "cursor": "7" })),
            (vec!["warm", "list", "--cursor", "c"], "warm_list", json!({ "cursor": "c" })),
            (vec!["warm", "save", "--name", "base", "--", "sb"], "warm_save", json!({ "name": "base", "sandbox_id": "sb" })),
            (vec!["warm", "delete", "--name", "base"], "warm_delete", json!({ "name": "base" })),
            (vec!["warm", "delete", "--id", "b1"], "warm_delete", json!({ "id": "b1" })),
        ];
        for (args, method, params) in cases {
            assert_eq!(request(&args, &ttl, Some(b"hi")), Some((method, params)), "{args:?}");
        }
        for args in [vec!["describe"], vec!["screen-start", "--", "sb"], vec!["create", "--ttl", "soon"], vec!["create", "--image"], vec!["upload-tar", "--", "sb", "--dest", "/w"], vec![]] {
            assert_eq!(request(&args, &[], None), None, "{args:?}");
        }
    }

    #[tokio::test]
    async fn a_line_longer_than_any_may_be_is_never_read_whole() {
        let mut from = BufReader::with_capacity(4, &b"12345\n\n123456\n"[..]);
        assert!(matches!(next_line(&mut from, 5).await, Line::Whole(l) if l == b"12345"));
        assert!(matches!(next_line(&mut from, 5).await, Line::Whole(l) if l.is_empty()));
        assert!(matches!(next_line(&mut from, 5).await, Line::TooLong));
        let mut cut = BufReader::new(&b"{\"id\":1"[..]);
        assert!(matches!(next_line(&mut cut, 50).await, Line::End), "a line cut short is none");
    }

    /// Many are asked at once of one program, each told its own answer
    /// whichever comes first; what a command is given, prints and exits with
    /// is as it is when run.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn many_are_asked_at_once_and_answered_in_any_order() {
        let lab = Lab::new("many", Times::default());
        let order = Mutex::new(Vec::new());
        let say = |name: &'static str, line: &'static str| {
            let (lab, order) = (&lab, &order);
            async move {
                let called = lab.sh(line).await.unwrap();
                held(order).push(name);
                called
            }
        };
        // The first ends only once the second did.
        let (slow, fast, state) = tokio::join!(
            say("slow", "while [ ! -f go ]; do sleep 0.02; done; echo slow"),
            say("fast", "echo fast; echo err >&2; touch go; exit 3"),
            lab.call(&["status", "--", "sb-1"], SOON, None),
        );
        assert_eq!((slow.code, slow.stdout.as_str()), (Some(0), "slow\n"));
        assert_eq!((fast.code, fast.stdout.as_str(), fast.stderr.as_str()), (Some(3), "fast\n", "err\n"));
        assert_eq!(state.unwrap().out["state"], "running");
        assert_eq!(*held(&order), ["fast", "slow"]);
        let given = lab.call(&["exec", "--", "sb-1", "cat"], SOON, Some(b"a\0b".to_vec())).await.unwrap();
        assert_eq!(given.stdout, "a\0b");
        let gone = lab.call(&["status", "--", "sb-none"], SOON, None).await.unwrap();
        assert_eq!((gone.code, &gone.out["error"]["code"]), (Some(1), &json!("not_found")));
        assert_eq!((lab.pids().len(), lab.lines("cli").len()), (1, 0), "one program, and none run per command");
    }

    /// What runs out of time is cancelled there, and the daemon goes on. A
    /// sandbox its `create` made by then is its answer all the same.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn what_runs_out_of_time_is_cancelled_and_a_sandbox_made_is_kept() {
        let lab = Lab::new("late", Times::default());
        let why = lab.call(&["exec", "--", "sb-1", "sleep", "60"], Duration::from_secs(1), None).await.unwrap_err();
        assert!(why.ends_with("exec did not answer within 1 s"), "{why}");
        assert_eq!(lab.lines("cancels").len(), 1);
        lab.put("create-slow", "");
        let made = lab.call(&["create", "--image", "default", "--thread", "t"], Duration::from_secs(1), None).await.unwrap();
        assert_eq!((&made.out["state"], made.out["id"].as_str()), (&json!("starting"), lab.lines("made").first().map(String::as_str)));
        assert_eq!((lab.lines("cancels").len(), lab.pids().len(), lab.lines("destroyed").len()), (2, 1, 0));
    }

    /// A `create` its caller let go of leaves no sandbox behind.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_sandbox_made_for_a_create_let_go_of_is_destroyed() {
        let lab = Lab::new("let-go", Times::default());
        lab.put("create-slow", "");
        tokio::select! {
            made = lab.call(&["create", "--image", "default", "--thread", "t"], SOON, None) => panic!("{made:?}"),
            () = until("made", || !lab.lines("made").is_empty()) => {}
        }
        until("destroyed", || lab.lines("destroyed") == lab.lines("made")).await;
        assert_eq!(lab.lines("cancels").len(), 1);
    }

    /// A daemon that ends takes what it was asked with it, said so: what may
    /// be asked again is run instead, what may not is not. The next to ask
    /// starts another; one that keeps ending is passed over.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_daemon_that_ends_is_started_again_and_one_that_keeps_ending_is_passed_over() {
        let lab = Lab::new("ends", Times { pass_over: Duration::from_secs(600), ..Times::default() });
        let (other, died) = tokio::join!(lab.sh("sleep 60"), async {
            until("asked", || lab.lines("asked").len() == 1).await;
            lab.call(&["exec", "--", "sb-1", "die"], SOON, None).await
        });
        for why in [other.unwrap_err(), died.unwrap_err()] {
            assert!(why.contains("its daemon ended before it answered (unexpected eof)"), "{why}");
        }
        assert!(lab.lines("cli").is_empty(), "a command is never run twice");
        assert_eq!(lab.sh("echo again").await.unwrap().stdout, "again\n");
        assert_eq!(lab.pids().len(), 2);
        lab.put("count-dies", "");
        assert_eq!(lab.call(&["count"], SOON, None).await.unwrap().out["active"], 1);
        assert_eq!(lab.lines("cli"), ["count"], "a read is asked again");
        // Its second end in a row.
        assert_eq!(lab.sh("echo by itself").await.unwrap().stdout, "by itself\n");
        assert_eq!((lab.pids().len(), lab.lines("cli").len()), (2, 2));
        assert!(lab.pids().into_iter().all(|pid| !runs(pid)));
    }

    /// One that does not start never fails a command: each is run by itself,
    /// and it is tried again later.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_daemon_that_does_not_start_leaves_its_commands_to_be_run() {
        let lab = Lab::new("no-start", Times { pass_over: Duration::from_secs(3), ..Times::default() });
        lab.put("no-daemon", "");
        for n in 1..=2 {
            assert_eq!(lab.call(&["count"], SOON, None).await.unwrap().out["active"], 1);
            assert_eq!((lab.lines("cli").len(), lab.pids().len()), (n, 1), "not tried at every command");
        }
        let why = Daemon::start(&lab.plugin, &lab.secrets, Times::default()).await.err().unwrap();
        assert!(why.contains("exited 4") && why.contains("no key like [redacted]") && !why.contains(SECRET), "{why}");
        assert!(check(&lab.plugin, &lab.secrets).await.is_err());
        lab.lift("no-daemon");
        tokio::time::sleep(Duration::from_millis(3100)).await;
        assert_eq!(lab.call(&["count"], SOON, None).await.unwrap().out["active"], 1);
        assert_eq!(lab.lines("cli").len(), 2, "asked of its daemon now");
        assert_eq!(check(&lab.plugin, &lab.secrets).await, Ok(()));
    }

    /// Another secret, or another program in its place, is another daemon;
    /// the old one is ended. One asked with the old secret still runs its
    /// commands one by one.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_changed_secret_or_program_is_another_daemon() {
        let mut lab = Lab::new("changed", Times::default());
        lab.sh("true").await.unwrap();
        let old = lab.secrets.clone();
        lab.secrets = secret_env(&[], "sk-live-another-0123456789");
        lab.note(Takes { daemon: true, upload_tar: true });
        let first = lab.pids()[0];
        until("the old one ended", || !runs(first)).await;
        let told = lab.sh("printf %s \"$PILL_SANDBOX_CREDENTIAL\" | wc -c").await.unwrap();
        assert_eq!((told.stdout.trim(), lab.pids().len()), ("26", 2));
        call(&lab.provider, &lab.plugin, &["count"], &old, &[], SOON, None).await.unwrap();
        assert_eq!((lab.lines("cli").len(), lab.pids().len()), (1, 2));

        // Upgraded in place.
        lab.put("pill-sandbox-lab", &format!("{PLUGIN}\n"));
        lab.sh("true").await.unwrap();
        assert_eq!(lab.pids().len(), 3);
        // It takes none any more.
        lab.note(Takes { daemon: false, upload_tar: true });
        until("ended", || lab.pids().into_iter().all(|pid| !runs(pid))).await;
        lab.sh("true").await.unwrap();
        assert_eq!((lab.lines("cli").len(), lab.pids().len()), (2, 3));
    }

    /// None is left running: not once its hub lets its daemons go, nor one
    /// nobody asks anything.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn no_daemon_outlives_its_hub_or_its_use() {
        let mut lab = Lab::new("outlives", Times::default());
        lab.sh("true").await.unwrap();
        assert!(runs(lab.pids()[0]));
        lab.pool = Arc::default();
        until("ended with its pool", || !runs(lab.pids()[0])).await;
        assert_eq!(takes(&lab.provider, &lab.plugin, &lab.secrets), Takes::default());

        let lab = Lab::new("idle", Times { idle: Duration::from_millis(400), ..Times::default() });
        lab.sh("sleep 1").await.unwrap();
        assert!(runs(lab.pids()[0]), "never while it is asked something");
        until("let go", || !runs(lab.pids()[0])).await;
        lab.sh("true").await.unwrap();
        assert_eq!(lab.pids().len(), 2, "and started again when it is asked");
    }

    /// Neither side takes a line longer than any may be: a request that long
    /// is run as a command, and a daemon that writes one is ended.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_line_too_long_is_neither_sent_nor_taken() {
        let lab = Lab::new("long", Times::default());
        let big = vec![b'x'; MAX_LINE_BYTES / 4 * 3];
        let called = lab.call(&["exec", "--", "sb-1", "wc", "-c"], SOON, Some(big.clone())).await.unwrap();
        assert_eq!((called.stdout.trim(), lab.lines("cli").len()), (big.len().to_string().as_str(), 1));
        let why = lab.call(&["exec", "--", "sb-1", "long"], SOON, None).await.unwrap_err();
        assert!(why.contains("its daemon ended"), "{why}");
        until("ended", || !runs(lab.pids()[0])).await;
        assert_eq!(lab.sh("echo on").await.unwrap().stdout, "on\n");
        let much = lab.sh("head -c 4194305 /dev/zero").await.unwrap_err();
        assert!(much.ends_with("exec printed more than 4 MiB"), "{much}");
    }

    /// An answer that holds its secret is one a command printed it in:
    /// redacted, and dropped, however it is written.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_answer_that_holds_its_secret_is_dropped() {
        let lab = Lab::new("leaks", Times::default());
        for how in ["plain", "escaped", "error"] {
            lab.put("leaks", how);
            let called = lab.call(&["count"], SOON, None).await.unwrap();
            assert!(called.leaked && !format!("{called:?}").contains(SECRET), "{how}: {called:?}");
            let why = sandboxes::answer_err(called, "count").unwrap_err();
            assert_eq!((why.leaked, why.code.as_deref()), if how == "error" { (false, Some("unauthorized")) } else { (true, None) }, "{how}: {why:?}");
        }
        lab.lift("leaks");
        let printed = lab.sh("echo \"k=$PILL_SANDBOX_CREDENTIAL\"; echo \"$PILL_SANDBOX_CREDENTIAL\" >&2").await.unwrap();
        assert_eq!((printed.leaked, printed.stdout.as_str(), printed.stderr.as_str()), (true, "k=[redacted]\n", "[redacted]\n"));
        assert!(lab.lines("cli").is_empty());
    }

    /// One that answers nothing any more, a cancel and a `ping` least of
    /// all, is ended, and the next to ask starts another.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_daemon_that_answers_nothing_is_ended() {
        let quick = Duration::from_millis(300);
        let lab = Lab::new("wedged", Times { grace: quick, ping: quick, ..Times::default() });
        let why = lab.call(&["exec", "--", "sb-1", "wedge"], Duration::from_secs(1), None).await.unwrap_err();
        assert!(why.contains("did not answer within 1 s"), "{why}");
        until("ended", || !runs(lab.pids()[0])).await;
        assert_eq!(lab.sh("echo on").await.unwrap().stdout, "on\n");
        assert_eq!((lab.pids().len(), lab.lines("cli").len()), (2, 0));
    }

    /// A daemon reads an archive of the upload's own, there until it answers
    /// and removed then, even once its caller let go of both. Run as a
    /// command, the plugin is named the caller's.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_archive_is_there_until_its_upload_is_answered() {
        let lab = Lab::new("archive", Times::default());
        let archive = lab.dir.join("job_1.tgz");
        let dest = lab.dir.join("boxes/sb-1/deep/er").to_string_lossy().into_owned();
        std::fs::create_dir_all(lab.dir.join("src")).unwrap();
        lab.put("src/a.txt", "a");
        assert!(std::process::Command::new("tar").arg("-czf").arg(&archive).arg("-C").arg(lab.dir.join("src")).arg("a.txt").status().unwrap().success());
        let size = std::fs::metadata(&archive).unwrap().len();
        let tar = TarUpload { archive: &archive, dest: &dest, compression: TarCompression::Gzip, sha256: None };
        let send = || upload_tar(&lab.provider, &lab.plugin, &lab.secrets, "sb-1", &tar, SOON);
        let done = send().await.unwrap();
        assert_eq!((done.code, &done.out["bytes_uploaded"]), (Some(0), &json!(size)));
        assert_eq!(std::fs::read_to_string(Path::new(&dest).join("a.txt")).unwrap(), "a");
        let asked: Value = serde_json::from_str(&lab.lines("tars")[0]).unwrap();
        let read = Path::new(asked["source_path"].as_str().unwrap()).file_name().unwrap().to_string_lossy().into_owned();
        assert!(read.starts_with("job_1.tgz.") && asked["dest"] == dest.as_str() && asked["compression"] == "gzip", "{asked}");
        assert!(lab.staged().is_empty() && archive.exists());

        lab.put("tar-slow", "");
        tokio::select! {
            done = send() => panic!("{done:?}"),
            () = until("asked", || lab.lines("tars").len() == 2) => {}
        }
        std::fs::remove_file(&archive).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(lab.staged().len(), 1, "it has not answered yet");
        lab.lift("tar-slow");
        until("removed", || lab.staged().is_empty()).await;
        assert_eq!(lab.lines("tars-done"), [size.to_string(), size.to_string()], "read whole, once its caller was gone");

        std::fs::write(&archive, "").unwrap();
        lab.note(Takes { daemon: false, upload_tar: true });
        let _ = send().await.unwrap();
        assert_eq!(lab.lines("cli"), [format!("upload-tar -- sb-1 --dest {dest} --compression gzip --file {}", archive.display())]);
    }
}
