//! Reads of the disk that macOS may hold, waited on for a while and no
//! longer ([`probe_bounded`], [`probe_bounded_async`]).
//!
//! macOS holds an `open`, a `stat` or a listing of a protected folder (a
//! disk under `/Volumes`, `~/Documents`, a file only Full Disk Access
//! reads) in the kernel until its privacy prompt is answered, however long
//! that takes, and no timeout reaches into it. A read like that on a Tokio
//! worker stalls every task on it, the link to the hub among them. So such
//! a read runs here, on a thread of its own outside Tokio (never a worker,
//! never the blocking pool), and its caller waits only so long.
//!
//! Each read is kept under a key (the folder it reads, made plain): while
//! one is held for a key, another for it starts no second thread, it waits
//! for the first at most as long as it would have waited for its own, and
//! then reads anew. The threads held at once are bounded
//! ([`MAX_HELD`]): past it a read is refused at once rather than another
//! thread left in the kernel. One held past its caller's wait is still
//! there when it returns (the person allowed it): its key is let go and
//! whoever waits on it ([`Pending::finished`]) is told.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The most reads held at once, each on a thread of its own.
pub const MAX_HELD: usize = 64;

/// Why a read did not answer within its wait.
#[derive(Debug, Clone)]
pub struct ProbeTimedOut {
    /// The key it was read under ([`normalize`]).
    pub key: PathBuf,
    /// The read still held (this one, or the one for the same key it
    /// waited on): told when it returns. None when no thread was started
    /// ([`MAX_HELD`] held already), or the read was lost (it panicked).
    pub pending: Option<Pending>,
    /// Why, in kind.
    pub why: ProbeFailure,
}

/// The kinds of [`ProbeTimedOut`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProbeFailure {
    /// Held past its wait (macOS most likely waits on its prompt), or one
    /// for the same key already was.
    Held,
    /// Not tried: [`MAX_HELD`] reads are held already.
    Full,
    /// Its thread ended without an answer (it panicked).
    Lost,
}

impl ProbeTimedOut {
    fn held(key: PathBuf, inflight: Arc<Inflight>) -> ProbeTimedOut {
        ProbeTimedOut { key, pending: Some(Pending(inflight)), why: ProbeFailure::Held }
    }

    fn full(key: PathBuf) -> ProbeTimedOut {
        ProbeTimedOut { key, pending: None, why: ProbeFailure::Full }
    }

    fn lost(key: PathBuf) -> ProbeTimedOut {
        ProbeTimedOut { key, pending: None, why: ProbeFailure::Lost }
    }

    /// Whether a read is still held in the kernel for its key: macOS most
    /// likely waits on its privacy prompt.
    pub fn is_held(&self) -> bool {
        self.pending.as_ref().is_some_and(|pending| !pending.is_done())
    }
}

impl std::fmt::Display for ProbeTimedOut {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.why {
            ProbeFailure::Held => write!(f, "reading {} did not answer in time: macOS may be holding it behind a privacy prompt", self.key.display()),
            ProbeFailure::Full => write!(f, "reading {} was not tried: {MAX_HELD} reads of the disk are held already", self.key.display()),
            ProbeFailure::Lost => write!(f, "reading {} failed: the read ended without an answer", self.key.display()),
        }
    }
}

impl std::error::Error for ProbeTimedOut {}

/// One read held for a key, as long as its thread runs.
#[derive(Default)]
struct Inflight {
    done: Mutex<bool>,
    changed: Condvar,
    notify: tokio::sync::Notify,
    /// A caller already gave up waiting on it: another for its key is
    /// refused at once rather than waiting the same hold out again.
    timed_out: std::sync::atomic::AtomicBool,
}

impl Inflight {
    fn finish(&self) {
        *self.done.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = true;
        self.changed.notify_all();
        self.notify.notify_waiters();
    }

    fn gave_up(&self) {
        self.timed_out.store(true, Ordering::Release);
    }

    fn given_up(&self) -> bool {
        self.timed_out.load(Ordering::Acquire)
    }

    fn is_done(&self) -> bool {
        *self.done.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Waits until it is done, at most until `deadline`. Whether it is.
    fn wait_until(&self, deadline: Instant) -> bool {
        let mut done = self.done.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        while !*done {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            done = self.changed.wait_timeout(done, left).unwrap_or_else(std::sync::PoisonError::into_inner).0;
        }
        true
    }

    async fn finished(&self) {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.is_done() {
                return;
            }
            notified.await;
        }
    }
}

/// A read still held past its caller's wait ([`ProbeTimedOut::pending`]).
#[derive(Clone)]
pub struct Pending(Arc<Inflight>);

impl std::fmt::Debug for Pending {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Pending").field("done", &self.is_done()).finish()
    }
}

impl Pending {
    /// Whether its thread has returned.
    pub fn is_done(&self) -> bool {
        self.0.is_done()
    }

    /// Once its thread has returned: the read macOS held was let through
    /// (or refused), and the folder is worth reading again.
    pub async fn finished(&self) {
        self.0.finished().await;
    }

    /// [`Pending::finished`], waiting at most `wait`, off Tokio. Whether it
    /// has.
    pub fn wait(&self, wait: Duration) -> bool {
        self.0.wait_until(Instant::now() + wait)
    }
}

/// Where the reads held are kept, by key, and how many threads run.
pub struct Probes {
    held: Mutex<HashMap<PathBuf, Arc<Inflight>>>,
    threads: AtomicUsize,
    max: usize,
}

impl Probes {
    pub fn new(max: usize) -> Probes {
        Probes { held: Mutex::new(HashMap::new()), threads: AtomicUsize::new(0), max }
    }

    /// The node's own.
    pub fn global() -> &'static Probes {
        static PROBES: OnceLock<Probes> = OnceLock::new();
        PROBES.get_or_init(|| Probes::new(MAX_HELD))
    }

    /// The threads running reads now.
    pub fn running(&self) -> usize {
        self.threads.load(Ordering::Acquire)
    }

    /// Whether a read is held for `key` now.
    pub fn is_held(&self, key: &Path) -> bool {
        self.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner).contains_key(&normalize(key))
    }

    /// Starts `job` on a thread of its own under `key`. Given back, with the
    /// read already held for `key` (if any), when it is not started.
    fn start(&'static self, key: &Path, job: Job) -> Result<Arc<Inflight>, (Job, Option<Arc<Inflight>>)> {
        let mut held = self.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(other) = held.get(key) {
            return Err((job, Some(other.clone())));
        }
        if self.threads.load(Ordering::Acquire) >= self.max {
            return Err((job, None));
        }
        let inflight = Arc::new(Inflight::default());
        held.insert(key.to_owned(), inflight.clone());
        self.threads.fetch_add(1, Ordering::AcqRel);
        drop(held);
        // However the read ends (or its thread never starts), its key is
        // let go and its waiters told.
        struct Done(&'static Probes, PathBuf, Arc<Inflight>);
        impl Drop for Done {
            fn drop(&mut self) {
                let mut held = self.0.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                if held.get(&self.1).is_some_and(|now| Arc::ptr_eq(now, &self.2)) {
                    held.remove(&self.1);
                }
                drop(held);
                self.0.threads.fetch_sub(1, Ordering::AcqRel);
                self.2.finish();
            }
        }
        let done = Done(self, key.to_owned(), inflight.clone());
        let run = move || {
            let _done = done;
            job();
        };
        match std::thread::Builder::new().name("fs-probe".into()).spawn(run) {
            Ok(_) => Ok(inflight),
            Err(err) => {
                // The closure was dropped unrun, and `Done` with it: the key
                // is let go. Nothing more can be tried for it now.
                tracing::warn!(error = %err, key = %key.display(), "a read of the disk could not be given a thread");
                Err((Box::new(|| {}) as Job, None))
            }
        }
    }

    /// [`probe_bounded`] on these probes.
    pub fn probe<T: Send + 'static>(&'static self, key: &Path, wait: Duration, op: impl FnOnce() -> T + Send + 'static) -> Result<T, ProbeTimedOut> {
        let key = normalize(key);
        let deadline = Instant::now() + wait;
        let (send, answer) = std::sync::mpsc::channel();
        let mut job: Job = Box::new(move || {
            let _ = send.send(op());
        });
        loop {
            match self.start(&key, job) {
                Ok(inflight) => {
                    let left = deadline.saturating_duration_since(Instant::now());
                    return match answer.recv_timeout(left) {
                        Ok(value) => Ok(value),
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err(ProbeTimedOut::lost(key)),
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                            inflight.gave_up();
                            Err(ProbeTimedOut::held(key, inflight))
                        }
                    };
                }
                Err((_, None)) => return Err(ProbeTimedOut::full(key)),
                // One a caller already gave up on: not waited out again.
                Err((_, Some(other))) if other.given_up() => return Err(ProbeTimedOut::held(key, other)),
                Err((again, Some(other))) => {
                    if !other.wait_until(deadline) {
                        other.gave_up();
                        return Err(ProbeTimedOut::held(key, other));
                    }
                    job = again;
                }
            }
        }
    }

    /// [`probe_bounded_async`] on these probes.
    pub async fn probe_async<T: Send + 'static>(&'static self, key: &Path, wait: Duration, op: impl FnOnce() -> T + Send + 'static) -> Result<T, ProbeTimedOut> {
        let key = normalize(key);
        let deadline = tokio::time::Instant::now() + wait;
        let (send, mut answer) = tokio::sync::oneshot::channel();
        let mut job: Job = Box::new(move || {
            let _ = send.send(op());
        });
        loop {
            match self.start(&key, job) {
                Ok(inflight) => {
                    return match tokio::time::timeout_at(deadline, &mut answer).await {
                        Ok(Ok(value)) => Ok(value),
                        Ok(Err(_)) => Err(ProbeTimedOut::lost(key)),
                        Err(_) => {
                            inflight.gave_up();
                            Err(ProbeTimedOut::held(key, inflight))
                        }
                    };
                }
                Err((_, None)) => return Err(ProbeTimedOut::full(key)),
                // One a caller already gave up on: not waited out again.
                Err((_, Some(other))) if other.given_up() => return Err(ProbeTimedOut::held(key, other)),
                Err((again, Some(other))) => {
                    if tokio::time::timeout_at(deadline, other.finished()).await.is_err() {
                        other.gave_up();
                        return Err(ProbeTimedOut::held(key, other));
                    }
                    job = again;
                }
            }
        }
    }
}

type Job = Box<dyn FnOnce() + Send + 'static>;

/// Runs `op` (a read of `key`) on a thread of its own outside Tokio, and
/// waits for it at most `wait`, off whatever thread calls it. A read for the
/// same key already held is waited on instead of a second started
/// ([module docs](self)).
pub fn probe_bounded<T: Send + 'static>(key: impl AsRef<Path>, wait: Duration, op: impl FnOnce() -> T + Send + 'static) -> Result<T, ProbeTimedOut> {
    Probes::global().probe(key.as_ref(), wait, op)
}

/// [`probe_bounded`] for a task: it waits without holding its worker.
pub async fn probe_bounded_async<T: Send + 'static>(key: impl AsRef<Path>, wait: Duration, op: impl FnOnce() -> T + Send + 'static) -> Result<T, ProbeTimedOut> {
    Probes::global().probe_async(key.as_ref(), wait, op).await
}

/// A key made plain: `.` gone, `..` taken back, no trailing `/`. Never
/// read from the disk (that is what may hang).
pub fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Whether a folder is one macOS guards behind a privacy prompt: under
/// `/Volumes`, or the home's Documents, Desktop, Downloads or Library.
pub fn tcc_sensitive(path: &Path, home: Option<&Path>) -> bool {
    tcc_scope(path, home).is_some()
}

/// What macOS asks about for a folder it guards ([`tcc_sensitive`]): the
/// folder its grant is for (a disk under `/Volumes`, or the home's folder),
/// and the permission's canonical name. None for a folder it does not
/// guard.
pub fn tcc_scope(path: &Path, home: Option<&Path>) -> Option<(PathBuf, &'static str)> {
    let path = normalize(path);
    let mut parts = path.components();
    if parts.next() == Some(Component::RootDir) && parts.next().is_some_and(|part| part.as_os_str() == "Volumes") {
        let volume = parts.next()?;
        return Some((Path::new("/Volumes").join(volume.as_os_str()), "removable_volumes"));
    }
    let home = home.filter(|home| home.is_absolute())?;
    let rest = path.strip_prefix(home).ok()?;
    let top = rest.components().next()?;
    let name = top.as_os_str().to_str()?;
    matches!(name, "Documents" | "Desktop" | "Downloads" | "Library").then(|| (home.join(name), "folder_access"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn probes() -> &'static Probes {
        Box::leak(Box::new(Probes::new(4)))
    }

    /// A gate a read waits behind, as macOS holds one behind its prompt.
    #[derive(Clone, Default)]
    struct Gate(Arc<(Mutex<bool>, Condvar)>);

    impl Gate {
        fn wait(&self) {
            let mut open = self.0.0.lock().unwrap();
            while !*open {
                open = self.0.1.wait(open).unwrap();
            }
        }
        fn open(&self) {
            *self.0.0.lock().unwrap() = true;
            self.0.1.notify_all();
        }
    }

    #[test]
    fn a_read_that_answers_in_time_gives_its_answer_and_lets_its_key_go() {
        let probes = probes();
        assert_eq!(probes.probe(Path::new("/tmp/a"), Duration::from_secs(5), || 7).unwrap(), 7);
        let deadline = Instant::now() + Duration::from_secs(5);
        while probes.running() > 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(probes.running(), 0);
        assert!(!probes.is_held(Path::new("/tmp/a")));
    }

    #[test]
    fn a_held_read_times_out_without_hanging_and_a_retry_starts_no_second_thread() {
        let probes = probes();
        let gate = Gate::default();
        let started = Arc::new(AtomicUsize::new(0));
        let op = |gate: Gate, started: Arc<AtomicUsize>| {
            move || {
                started.fetch_add(1, Ordering::SeqCst);
                gate.wait();
                1
            }
        };
        let began = Instant::now();
        let first = probes.probe(Path::new("/Volumes/Disk/./x/"), Duration::from_millis(50), op(gate.clone(), started.clone())).unwrap_err();
        assert!(began.elapsed() < Duration::from_secs(2), "the caller never waits out the hold");
        assert!(first.is_held());
        assert_eq!(first.key, PathBuf::from("/Volumes/Disk/x"));
        // Retries while it is held: no thread more, each waits its own wait.
        for _ in 0..3 {
            let again = probes.probe(Path::new("/Volumes/Disk/x"), Duration::from_millis(20), op(gate.clone(), started.clone())).unwrap_err();
            assert!(again.is_held());
        }
        assert_eq!(started.load(Ordering::SeqCst), 1);
        assert_eq!(probes.running(), 1);
        // The person allows it: the key goes, its waiters are told, and a
        // read now answers.
        let pending = first.pending.clone().unwrap();
        gate.open();
        assert!(pending.wait(Duration::from_secs(5)));
        assert!(!probes.is_held(Path::new("/Volumes/Disk/x")));
        assert_eq!(probes.probe(Path::new("/Volumes/Disk/x"), Duration::from_secs(5), || 2).unwrap(), 2);
    }

    #[test]
    fn a_read_beside_one_still_in_its_wait_waits_on_it_and_reads_anew() {
        let probes = probes();
        let gate = Gate::default();
        let g = gate.clone();
        // One still within its own wait: nobody gave up on it yet.
        let first = std::thread::spawn(move || probes.probe(Path::new("/k"), Duration::from_secs(5), move || g.wait()).is_ok());
        let deadline = Instant::now() + Duration::from_secs(5);
        while !probes.is_held(Path::new("/k")) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(2));
        }
        let opener = {
            let gate = gate.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(50));
                gate.open();
            })
        };
        assert_eq!(probes.probe(Path::new("/k"), Duration::from_secs(5), || "fresh").unwrap(), "fresh", "no spurious failure beside a quick read");
        assert!(first.join().unwrap());
        opener.join().unwrap();
    }

    /// Once a caller gave up on a held read, the next for its key is refused
    /// at once (a node putting back many threads on one held disk never
    /// waits the hold out once per thread), and is fine again once it returns.
    #[test]
    fn a_read_someone_gave_up_on_refuses_the_next_at_once() {
        let probes = probes();
        let gate = Gate::default();
        let g = gate.clone();
        let first = probes.probe(Path::new("/Volumes/Gone"), Duration::from_millis(20), move || g.wait()).unwrap_err();
        assert!(first.is_held() && first.why == ProbeFailure::Held);
        let began = Instant::now();
        for _ in 0..5 {
            let again = probes.probe(Path::new("/Volumes/Gone"), Duration::from_secs(5), || ()).unwrap_err();
            assert!(again.is_held());
        }
        assert!(began.elapsed() < Duration::from_millis(500), "refused at once: {:?}", began.elapsed());
        let pending = first.pending.unwrap();
        gate.open();
        assert!(pending.wait(Duration::from_secs(5)));
        assert!(probes.probe(Path::new("/Volumes/Gone"), Duration::from_secs(5), || ()).is_ok());
    }

    /// A read whose thread panics is lost, not held; one past the most held
    /// says so.
    #[test]
    fn a_lost_read_and_a_refused_one_say_which() {
        let probes = probes();
        let lost = probes.probe(Path::new("/panics"), Duration::from_secs(5), || -> u8 { panic!("a read that panics") }).unwrap_err();
        assert_eq!(lost.why, ProbeFailure::Lost);
        assert!(lost.pending.is_none() && !lost.is_held());
        assert!(lost.to_string().contains("without an answer"));
        assert!(ProbeTimedOut::full(PathBuf::from("/x")).to_string().contains("held already"));
    }

    #[test]
    fn past_the_most_held_a_read_is_refused_at_once() {
        let probes = probes();
        let gate = Gate::default();
        for n in 0..4 {
            let g = gate.clone();
            assert!(probes.probe(Path::new(&format!("/held/{n}")), Duration::from_millis(5), move || g.wait()).unwrap_err().is_held());
        }
        let ran = Arc::new(AtomicBool::new(false));
        let r = ran.clone();
        let refused = probes.probe(Path::new("/held/more"), Duration::from_secs(5), move || r.store(true, Ordering::SeqCst)).unwrap_err();
        assert!(refused.pending.is_none() && !refused.is_held() && refused.why == ProbeFailure::Full);
        assert!(!ran.load(Ordering::SeqCst));
        gate.open();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn an_async_read_held_never_holds_the_runtime_and_is_told_when_let_through() {
        let probes = probes();
        let gate = Gate::default();
        let g = gate.clone();
        // On a runtime of one thread: a read held on it would stall this
        // very test, and the timer below would never fire.
        let held = probes.probe_async(Path::new("/Volumes/Slow"), Duration::from_millis(30), move || g.wait()).await.unwrap_err();
        assert!(held.is_held());
        let pending = held.pending.unwrap();
        let ticked = tokio::time::timeout(Duration::from_millis(20), tokio::time::sleep(Duration::from_millis(1))).await;
        assert!(ticked.is_ok(), "the runtime runs on");
        gate.open();
        tokio::time::timeout(Duration::from_secs(5), pending.finished()).await.expect("told once it returns");
        assert_eq!(probes.probe_async(Path::new("/Volumes/Slow"), Duration::from_secs(5), || 3).await.unwrap(), 3);
    }

    #[test]
    fn keys_are_made_plain_and_guarded_folders_named() {
        assert_eq!(normalize(Path::new("/a/./b/../c/")), PathBuf::from("/a/c"));
        let home = Path::new("/Users/me");
        assert_eq!(tcc_scope(Path::new("/Volumes/External/pill/x"), Some(home)), Some((PathBuf::from("/Volumes/External"), "removable_volumes")));
        assert_eq!(tcc_scope(Path::new("/Users/me/Documents/w"), Some(home)), Some((PathBuf::from("/Users/me/Documents"), "folder_access")));
        assert_eq!(tcc_scope(Path::new("/Users/me/code"), Some(home)), None);
        assert_eq!(tcc_scope(Path::new("/Volumes"), Some(home)), None);
        assert!(!tcc_sensitive(Path::new("/tmp/x"), None));
    }
}
