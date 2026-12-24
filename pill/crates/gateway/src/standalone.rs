//! The gateway run by itself, as its own process, before there is a hub to
//! run it.
//!
//! The program `pill-gateway` reads one file that names the addresses, the
//! accounts and the threads, and supplies the hub's part from what a lone
//! process has: secrets from its environment, accounts and threads from
//! the file, bindings kept in a small file of their own so that a restart
//! loses none, and records appended to a file that is cut at a set size.
//!
//! No secret is ever in a file here. The file names environment variables,
//! and the values are read from the environment when the program starts.
//!
//! Started by a hub, the program is given a link instead ([`Setup::link`]):
//! the file then names no accounts, no threads and no files of its own, and
//! everything is asked of the hub over the link ([`crate::link`]).

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use pill_proto::{Millis, ProjectId, RoleId, ThreadId};
use serde::{Deserialize, Serialize};

use crate::credentials::Keys;
use crate::hub::{
    AccountView, Accounts, Away, Binding, Fut, Hub, Learned, ModelState, Reports, RequestRecord,
    Secret, Secrets, Usage,
};
use crate::link::LinkSettings;
use crate::memory::{MemoryAccounts, MemoryThreads};
use crate::server::Config;

/// The file the program is started with.
#[derive(Clone, Debug, Deserialize)]
#[serde(try_from = "SetupFile")]
pub struct Setup {
    pub gateway: Config,
    /// The link to the hub that started the program. With it the hub
    /// supplies everything, and the file names nothing below.
    pub link: Option<LinkSettings>,
    pub accounts: Vec<AccountView>,
    pub threads: Vec<ThreadEntry>,
    /// Where the bindings are kept between runs. None: they are not kept.
    #[serde(default)]
    pub state: Option<PathBuf>,
    /// Where records are appended, one JSON object to a line. None: they
    /// are not written.
    #[serde(default)]
    pub usage: Option<PathBuf>,
    /// The size at which the records file is cut: it is renamed with `.1`
    /// after its name, taking the place of the one before, and a new one is
    /// begun. So at most twice this is ever kept.
    pub usage_max_bytes: u64,
}

/// The file as it is written: either a link, or accounts and threads.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetupFile {
    gateway: Config,
    #[serde(default)]
    link: Option<LinkSettings>,
    #[serde(default)]
    accounts: Option<Vec<AccountView>>,
    #[serde(default)]
    threads: Option<Vec<ThreadEntry>>,
    #[serde(default)]
    state: Option<PathBuf>,
    #[serde(default)]
    usage: Option<PathBuf>,
    #[serde(default = "usage_most")]
    usage_max_bytes: u64,
}

impl TryFrom<SetupFile> for Setup {
    type Error = String;

    fn try_from(file: SetupFile) -> Result<Setup, String> {
        let (accounts, threads) = match &file.link {
            // Alone, the file is where accounts and threads come from.
            None => (
                file.accounts.ok_or("missing field `accounts`")?,
                file.threads.ok_or("missing field `threads`")?,
            ),
            Some(_) => {
                let named = file.accounts.is_some()
                    || file.threads.is_some()
                    || file.state.is_some()
                    || file.usage.is_some();
                if named {
                    return Err(
                        "with a link, the hub supplies the accounts and the threads and keeps the bindings and the records: leave out `accounts`, `threads`, `state` and `usage`"
                            .into(),
                    );
                }
                (Vec::new(), Vec::new())
            }
        };
        Ok(Setup {
            gateway: file.gateway,
            link: file.link,
            accounts,
            threads,
            state: file.state,
            usage: file.usage,
            usage_max_bytes: file.usage_max_bytes,
        })
    }
}

fn usage_most() -> u64 {
    64 * 1024 * 1024
}

/// One thread that may ask.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ThreadEntry {
    /// The name of the environment variable that holds its token.
    pub token: String,
    pub thread: ThreadId,
    #[serde(default)]
    pub role: Option<RoleId>,
    #[serde(default)]
    pub project: Option<ProjectId>,
    #[serde(default)]
    pub ended: bool,
}

impl Setup {
    pub fn read(path: &Path) -> Result<Setup, String> {
        let text =
            fs::read_to_string(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
        serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))
    }

    /// The hub's part, made from the file and the environment.
    pub fn hub(&self) -> Result<(Hub, Arc<KeptAccounts>), String> {
        let secrets = Arc::new(EnvSecrets);
        let threads = Arc::new(MemoryThreads::default());
        for entry in &self.threads {
            let token = secrets.get(&entry.token).ok_or_else(|| {
                format!(
                    "the environment has no `{}` for thread {}",
                    entry.token, entry.thread
                )
            })?;
            threads.start(
                token.expose(),
                entry.thread.clone(),
                entry.role.clone(),
                entry.project.clone(),
            );
            if entry.ended {
                threads.end(&entry.thread);
            }
        }
        let accounts = Arc::new(KeptAccounts::open(
            self.accounts.clone(),
            self.state.clone(),
        )?);
        let usage: Arc<dyn Usage> = match &self.usage {
            Some(path) => Arc::new(FileUsage::open(path.clone(), self.usage_max_bytes)?),
            None => Arc::new(NoUsage),
        };
        let hub = Hub {
            threads,
            accounts: accounts.clone(),
            credentials: Arc::new(Keys::new(secrets.clone())),
            secrets,
            reports: Arc::new(StderrReports),
            usage,
        };
        Ok((hub, accounts))
    }
}

/// Raises this process's limit on open files as far as the system lets it,
/// and says what it is now. A request under way holds two: its own
/// connection and the provider's. The usual starting limit of 1024 is
/// used up by some 500 requests at once.
// The limit's type is not the same on every system.
#[cfg(unix)]
#[allow(clippy::unnecessary_cast)]
pub fn raise_file_limit() -> u64 {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: both calls are given a pointer to a whole `rlimit` that lives
    // for the call, and change nothing but this process's own limit.
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) != 0 {
            return 0;
        }
        if limit.rlim_cur < limit.rlim_max {
            let raised = libc::rlimit {
                rlim_cur: limit.rlim_max,
                rlim_max: limit.rlim_max,
            };
            if libc::setrlimit(libc::RLIMIT_NOFILE, &raised) == 0 {
                return raised.rlim_cur as u64;
            }
        }
    }
    limit.rlim_cur as u64
}

/// Windows has no limit on open files to raise: Winsock has no
/// `RLIMIT_NOFILE`, and a process's handles are bounded only by memory.
/// Says 0, as where the limit cannot be read.
#[cfg(not(unix))]
pub fn raise_file_limit() -> u64 {
    0
}

/// Secrets read from the program's environment, by variable name.
pub struct EnvSecrets;

impl Secrets for EnvSecrets {
    fn get(&self, name: &str) -> Option<Secret> {
        std::env::var(name)
            .ok()
            .filter(|v| !v.is_empty())
            .map(Secret::new)
    }
}

// ----------------------------------------------------------------- accounts

#[derive(Default, Serialize, Deserialize)]
struct Kept {
    bound: HashMap<ThreadId, String>,
}

/// Accounts from the setup file, with the bindings kept in a file so that
/// a restart loses none.
///
/// A binding is in memory before its request goes out, and in the file a
/// moment later: the file is written by [`KeptAccounts::save_if_changed`],
/// which the program calls from a thread of its own, never from a request.
pub struct KeptAccounts {
    inner: MemoryAccounts,
    path: Option<PathBuf>,
    changed: AtomicBool,
    saving: Mutex<()>,
}

impl KeptAccounts {
    pub fn open(accounts: Vec<AccountView>, path: Option<PathBuf>) -> Result<Self, String> {
        let inner = MemoryAccounts::new(accounts);
        if let Some(path) = path.as_deref().filter(|p| p.exists()) {
            let text = fs::read_to_string(path)
                .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
            let kept: Kept =
                serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
            inner.restore(kept.bound);
        }
        Ok(Self {
            inner,
            path,
            changed: AtomicBool::new(false),
            saving: Mutex::new(()),
        })
    }

    /// Writes the bindings out if any changed since the last time. The file
    /// is replaced whole, so a reader never sees half of one.
    pub fn save_if_changed(&self) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let _one_at_a_time = self.saving.lock().unwrap();
        if !self.changed.swap(false, Ordering::SeqCst) {
            return Ok(());
        }
        let kept = Kept {
            bound: self.inner.bound_now(),
        };
        let text = serde_json::to_string(&kept).map_err(|e| e.to_string())?;
        let partial = path.with_extension("partial");
        fs::write(&partial, text)
            .and_then(|_| fs::rename(&partial, path))
            .map_err(|e| format!("cannot write {}: {e}", path.display()))
    }
}

impl Accounts for KeptAccounts {
    fn copy<'a>(&'a self) -> Fut<'a, Arc<[AccountView]>> {
        self.inner.copy()
    }

    fn bound<'a>(&'a self, thread: &'a ThreadId) -> Fut<'a, Option<String>> {
        self.inner.bound(thread)
    }

    fn bind<'a>(&'a self, binding: Binding) -> Fut<'a, Result<(), Away>> {
        self.changed.store(true, Ordering::SeqCst);
        self.inner.bind(binding)
    }

    fn learned<'a>(&'a self, account: &'a str, what: Learned, at: Millis) -> Fut<'a, ()> {
        self.inner.learned(account, what, at)
    }
}

// -------------------------------------------------------------------- usage

struct NoUsage;

impl Usage for NoUsage {
    fn write(&self, _: &[RequestRecord]) {}
}

/// Records appended to a file, one JSON object to a line. Called only from
/// the ledger's thread.
pub struct FileUsage {
    path: PathBuf,
    most: u64,
    file: Mutex<(fs::File, u64)>,
}

impl FileUsage {
    pub fn open(path: PathBuf, most: u64) -> Result<Self, String> {
        let file = append(&path)?;
        let size = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok(Self {
            path,
            most: most.max(1),
            file: Mutex::new((file, size)),
        })
    }

    fn line(&self, line: &[u8]) {
        let mut file = self.file.lock().unwrap();
        if file.1 + line.len() as u64 > self.most {
            // Cut: this file takes the place of the one kept before it.
            let mut kept = self.path.clone().into_os_string();
            kept.push(".1");
            if fs::rename(&self.path, &kept).is_ok() {
                if let Ok(new) = append(&self.path) {
                    *file = (new, 0);
                }
            }
        }
        if file.0.write_all(line).is_ok() {
            file.1 += line.len() as u64;
        }
    }
}

fn append(path: &Path) -> Result<fs::File, String> {
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("cannot open {}: {e}", path.display()))
}

impl Usage for FileUsage {
    fn write(&self, batch: &[RequestRecord]) {
        let mut lines = Vec::with_capacity(batch.len() * 512);
        for record in batch {
            if serde_json::to_writer(&mut lines, record).is_ok() {
                lines.push(b'\n');
            }
        }
        self.line(&lines);
    }

    fn lost(&self, count: u64) {
        self.line(format!("{{\"lost\":{count}}}\n").as_bytes());
    }
}

// ------------------------------------------------------------------ reports

/// A model's state and a replaced worker, one line each on standard error.
/// Nothing is printed for a request.
struct StderrReports;

impl Reports for StderrReports {
    fn model_state(&self, model: &str, state: &ModelState) {
        let state = serde_json::to_string(state).unwrap_or_default();
        eprintln!("pill-gateway: model `{model}` is now {state}");
    }

    fn worker_replaced(&self, worker: usize, stuck_for_ms: u64) {
        eprintln!(
            "pill-gateway: worker {worker} had not run for {stuck_for_ms} ms and was replaced"
        );
    }
}
