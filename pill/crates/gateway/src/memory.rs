//! In-memory versions of everything a hub supplies.
//!
//! They are what the tests run on, and they show what each trait has to do.
//! The hub's own versions will keep the same things in the record.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};

use pill_proto::{Millis, ProjectId, RoleId, ThreadId};

use crate::credentials::Keys;
use crate::hub::{
    AccountView, Accounts, Arriving, Away, Binding, Fut, Hub, Learned, ModelState, Reports,
    RequestRecord, Seat, Secret, Secrets, Threads, Usage, Whose,
};

// ------------------------------------------------------------------ threads

#[derive(Default)]
pub struct MemoryThreads {
    by_token: Mutex<HashMap<String, (Seat, bool)>>,
}

impl MemoryThreads {
    /// A thread starts: its token works from now on.
    pub fn start(
        &self,
        token: &str,
        thread: ThreadId,
        role: Option<RoleId>,
        project: Option<ProjectId>,
    ) {
        let seat = Seat {
            thread,
            role,
            project,
            harness: None,
            root: None,
            compartment: None,
            eligible: None,
            turn: None,
            prefer: Vec::new(),
        };
        self.by_token
            .lock()
            .unwrap()
            .insert(token.to_owned(), (seat, false));
    }

    /// A thread starts on a seat given whole (its harness, the accounts
    /// it may use): its token works from now on.
    pub fn start_seat(&self, token: &str, seat: Seat) {
        self.by_token
            .lock()
            .unwrap()
            .insert(token.to_owned(), (seat, false));
    }

    /// A thread ends: its token stops working.
    pub fn end(&self, thread: &ThreadId) {
        for (seat, ended) in self.by_token.lock().unwrap().values_mut() {
            if &seat.thread == thread {
                *ended = true;
            }
        }
    }
}

impl Threads for MemoryThreads {
    fn whose<'a>(&'a self, token: &'a str) -> Fut<'a, Whose> {
        let found = self.by_token.lock().unwrap().get(token).cloned();
        Box::pin(async move {
            match found {
                Some((seat, false)) => Whose::Thread(seat),
                Some((seat, true)) => Whose::Ended(seat.thread),
                None => Whose::Unknown,
            }
        })
    }
}

// ----------------------------------------------------------------- accounts

#[derive(Default)]
struct AccountsInner {
    accounts: BTreeMap<String, AccountView>,
    bound: HashMap<ThreadId, String>,
    bindings: Vec<Binding>,
    learned: Vec<(String, Learned, Millis)>,
    copy: Option<Arc<[AccountView]>>,
}

/// Accounts and bindings held in memory.
#[derive(Default)]
pub struct MemoryAccounts {
    inner: Mutex<AccountsInner>,
}

impl MemoryAccounts {
    pub fn new(accounts: impl IntoIterator<Item = AccountView>) -> Self {
        let me = Self::default();
        for account in accounts {
            me.put(account);
        }
        me
    }

    /// Adds an account, or puts a changed one in its place.
    pub fn put(&self, account: AccountView) {
        let mut inner = self.inner.lock().unwrap();
        inner.accounts.insert(account.name.clone(), account);
        inner.copy = None;
    }

    /// Changes one account in place.
    pub fn change(&self, name: &str, change: impl FnOnce(&mut AccountView)) {
        let mut inner = self.inner.lock().unwrap();
        if let Some(account) = inner.accounts.get_mut(name) {
            change(account);
        }
        inner.copy = None;
    }

    pub fn remove(&self, name: &str) {
        let mut inner = self.inner.lock().unwrap();
        inner.accounts.remove(name);
        inner.copy = None;
    }

    pub fn get(&self, name: &str) -> Option<AccountView> {
        self.inner.lock().unwrap().accounts.get(name).cloned()
    }

    /// Every binding made, in order. One with `from` set is a move.
    pub fn bindings(&self) -> Vec<Binding> {
        self.inner.lock().unwrap().bindings.clone()
    }

    /// Everything learned, in order.
    pub fn learnings(&self) -> Vec<(String, Learned, Millis)> {
        self.inner.lock().unwrap().learned.clone()
    }

    /// The bindings as they stand, to carry to another gateway.
    pub fn bound_now(&self) -> HashMap<ThreadId, String> {
        self.inner.lock().unwrap().bound.clone()
    }

    /// Takes the bindings kept from an earlier run.
    pub fn restore(&self, bound: HashMap<ThreadId, String>) {
        let mut guard = self.inner.lock().unwrap();
        let inner = &mut *guard;
        for account in inner.accounts.values_mut() {
            account.threads = 0;
        }
        for name in bound.values() {
            if let Some(account) = inner.accounts.get_mut(name) {
                account.threads += 1;
            }
        }
        inner.bound = bound;
        inner.copy = None;
    }
}

impl Accounts for MemoryAccounts {
    fn copy<'a>(&'a self) -> Fut<'a, Arc<[AccountView]>> {
        let mut inner = self.inner.lock().unwrap();
        let copy = match &inner.copy {
            Some(copy) => copy.clone(),
            None => {
                let copy: Arc<[AccountView]> = inner.accounts.values().cloned().collect();
                inner.copy = Some(copy.clone());
                copy
            }
        };
        Box::pin(async move { copy })
    }

    fn bound<'a>(&'a self, thread: &'a ThreadId) -> Fut<'a, Option<String>> {
        let bound = self.inner.lock().unwrap().bound.get(thread).cloned();
        Box::pin(async move { bound })
    }

    fn bind<'a>(&'a self, binding: Binding) -> Fut<'a, Result<(), Away>> {
        let mut inner = self.inner.lock().unwrap();
        if let Some(old) = inner
            .bound
            .insert(binding.thread.clone(), binding.account.clone())
        {
            if let Some(account) = inner.accounts.get_mut(&old) {
                account.threads = account.threads.saturating_sub(1);
            }
        }
        if let Some(account) = inner.accounts.get_mut(&binding.account) {
            account.threads += 1;
        }
        inner.bindings.push(binding);
        inner.copy = None;
        Box::pin(async { Ok(()) })
    }

    fn learned<'a>(&'a self, account: &'a str, what: Learned, at: Millis) -> Fut<'a, ()> {
        let mut inner = self.inner.lock().unwrap();
        if let Some(row) = inner.accounts.get_mut(account) {
            crate::hub::learn(row, &what, at);
        }
        inner.learned.push((account.to_owned(), what, at));
        inner.copy = None;
        Box::pin(async {})
    }
}

// ------------------------------------------------------------------ secrets

#[derive(Default)]
pub struct MemorySecrets {
    by_name: Mutex<HashMap<String, Secret>>,
}

impl MemorySecrets {
    pub fn put(&self, name: &str, value: &str) {
        self.by_name
            .lock()
            .unwrap()
            .insert(name.to_owned(), Secret::new(value));
    }
}

impl Secrets for MemorySecrets {
    fn get(&self, name: &str) -> Option<Secret> {
        self.by_name.lock().unwrap().get(name).cloned()
    }
}

// ------------------------------------------------------------------ reports

/// Keeps what it is told, for a test to read.
#[derive(Default)]
pub struct MemoryReports {
    pub states: Mutex<Vec<(String, ModelState)>>,
    pub arriving: Mutex<Vec<Arriving>>,
    pub replaced: Mutex<Vec<(usize, u64)>>,
    /// The accounts whose limits were said to be out of date, in order.
    pub stale: Mutex<Vec<String>>,
}

impl MemoryReports {
    /// The last state told of a model.
    pub fn state_of(&self, model: &str) -> Option<ModelState> {
        let states = self.states.lock().unwrap();
        states
            .iter()
            .rev()
            .find(|(name, _)| name == model)
            .map(|(_, s)| s.clone())
    }
}

impl Reports for MemoryReports {
    fn model_state(&self, model: &str, state: &ModelState) {
        self.states
            .lock()
            .unwrap()
            .push((model.to_owned(), state.clone()));
    }

    fn arriving(&self, so_far: &Arriving) {
        self.arriving.lock().unwrap().push(so_far.clone());
    }

    fn worker_replaced(&self, worker: usize, stuck_for_ms: u64) {
        self.replaced.lock().unwrap().push((worker, stuck_for_ms));
    }

    fn quota_stale(&self, account: &str) {
        self.stale.lock().unwrap().push(account.to_owned());
    }
}

// -------------------------------------------------------------------- usage

/// Keeps every batch it is given, for a test to read. A record it was
/// given before, by its id, is dropped and counted: what a hub's own store
/// does with a record that reaches it twice.
#[derive(Default)]
pub struct MemoryUsage {
    pub batches: Mutex<Vec<Vec<RequestRecord>>>,
    pub lost: Mutex<u64>,
    seen: Mutex<HashSet<String>>,
    /// How many records were given a second time, and dropped.
    pub given_twice: Mutex<u64>,
}

impl MemoryUsage {
    pub fn records(&self) -> Vec<RequestRecord> {
        self.batches
            .lock()
            .unwrap()
            .iter()
            .flatten()
            .cloned()
            .collect()
    }
}

impl Usage for MemoryUsage {
    fn write(&self, batch: &[RequestRecord]) {
        let mut seen = self.seen.lock().unwrap();
        let mut fresh = Vec::with_capacity(batch.len());
        for record in batch {
            // A record with no id cannot be told from another.
            if record.id.is_empty() || seen.insert(record.id.clone()) {
                fresh.push(record.clone());
            } else {
                *self.given_twice.lock().unwrap() += 1;
            }
        }
        drop(seen);
        if !fresh.is_empty() {
            self.batches.lock().unwrap().push(fresh);
        }
    }

    fn lost(&self, count: u64) {
        *self.lost.lock().unwrap() += count;
    }
}

// ---------------------------------------------------------------------- hub

/// A whole hub held in memory, with each part kept by name so a test can
/// reach it.
#[derive(Clone, Default)]
pub struct MemoryHub {
    pub threads: Arc<MemoryThreads>,
    pub accounts: Arc<MemoryAccounts>,
    pub secrets: Arc<MemorySecrets>,
    pub reports: Arc<MemoryReports>,
    pub usage: Arc<MemoryUsage>,
}

impl MemoryHub {
    /// The hub as the gateway takes it, with key accounts' credentials read
    /// from the secrets.
    pub fn hub(&self) -> Hub {
        Hub {
            threads: self.threads.clone(),
            accounts: self.accounts.clone(),
            credentials: Arc::new(Keys::new(self.secrets.clone())),
            secrets: self.secrets.clone(),
            reports: self.reports.clone(),
            usage: self.usage.clone(),
        }
    }
}
