//! Synthetic providers (`synthetic_test`): in-memory stand-ins for a
//! connected integration's adapter, made by Rust alone (the hub's own tests
//! and conformance fixtures). No wire, tool or setting registers one, so a
//! hub in use has none and a `synthetic_test` binding there serves nothing.
//! Real adapters (`provides` on an integration's manifest) land in F3.

use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Mutex;
use std::time::Duration;

use pill_proto::view_contracts::{ContractOp, ContractSpec, ViewContractErrorCode};
use serde_json::{Map, Value};

/// A provider's future, on the heap.
pub type Answer<T> = Pin<Box<dyn Future<Output = Result<T, ViewContractErrorCode>> + Send + 'static>>;

/// One row as a provider gives it: its own id and revision, and fields the
/// hub checks against the contract before any View reads them.
#[derive(Clone, Debug, PartialEq)]
pub struct ProviderRow {
    pub id: String,
    pub rev: String,
    pub data: Value,
}

/// What serves a contract slot besides Pill's own store.
pub trait ContractProvider: Send + Sync {
    /// The contract it serves (`work.items@1`).
    fn contract(&self) -> &'static ContractSpec;
    /// How the Data sources sheet names it.
    fn label(&self) -> String;
    /// Whether it takes writes at all.
    fn writable(&self) -> bool;
    /// Every row, in its own order: the hub sorts and pages them.
    fn list(&self) -> Answer<Vec<ProviderRow>>;
    /// One write by compare-and-set, as the contract applies it. An
    /// adapter MUST answer `UnknownOutcome` (never `Unavailable` or
    /// `RateLimited`) whenever the write may have reached its upstream: on
    /// those two the hub lets the idempotency key go and a retry runs again.
    fn write(&self, op: &'static ContractOp, id: String, expected_rev: String, params: Map<String, Value>) -> Answer<ProviderRow>;
}

type FixtureRow = (u64, Map<String, Value>);

/// A synthetic in-memory provider: writable or not, its rows given in
/// reverse order (so the hub's own ordering is what a View reads), and a
/// delay a test sets to hold a read in flight.
pub struct Fixture {
    contract: &'static ContractSpec,
    label: String,
    writable: bool,
    reversed: bool,
    rows: Mutex<BTreeMap<String, FixtureRow>>,
    delay: Mutex<Duration>,
}

impl Fixture {
    pub fn new(contract: &'static ContractSpec, label: &str, writable: bool, reversed: bool) -> Fixture {
        Fixture { contract, label: label.to_owned(), writable, reversed, rows: Mutex::default(), delay: Mutex::new(Duration::ZERO) }
    }

    /// Puts a row as the provider's own data (no contract check: the hub's
    /// is what holds).
    pub fn seed(&self, id: &str, data: Value) {
        let map = data.as_object().cloned().unwrap_or_default();
        self.rows.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(id.to_owned(), (1, map));
    }

    /// How long each answer waits from now on.
    pub fn set_delay(&self, delay: Duration) {
        *self.delay.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = delay;
    }

    fn delay(&self) -> Duration {
        *self.delay.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn snapshot(&self) -> Vec<ProviderRow> {
        let rows = self.rows.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut out: Vec<ProviderRow> = rows.iter().map(|(id, (rev, data))| ProviderRow { id: id.clone(), rev: rev.to_string(), data: Value::Object(data.clone()) }).collect();
        if self.reversed {
            out.reverse();
        }
        out
    }
}

impl ContractProvider for std::sync::Arc<Fixture> {
    fn contract(&self) -> &'static ContractSpec {
        self.contract
    }

    fn label(&self) -> String {
        self.label.clone()
    }

    fn writable(&self) -> bool {
        self.writable
    }

    fn list(&self) -> Answer<Vec<ProviderRow>> {
        let (me, delay) = (self.clone(), self.delay());
        Box::pin(async move {
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            Ok(me.snapshot())
        })
    }

    fn write(&self, op: &'static ContractOp, id: String, expected_rev: String, params: Map<String, Value>) -> Answer<ProviderRow> {
        let (me, delay) = (self.clone(), self.delay());
        Box::pin(async move {
            if !me.writable {
                return Err(ViewContractErrorCode::Unsupported);
            }
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            let mut rows = me.rows.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let had = rows.get(&id).cloned();
            let now = had.as_ref().map_or(0, |(rev, _)| *rev);
            if expected_rev.parse::<u64>().ok() != Some(now) || (had.is_none() && !op.creates) {
                return Err(if had.is_none() && !op.creates { ViewContractErrorCode::Unavailable } else { ViewContractErrorCode::Conflict });
            }
            let after = me.contract.apply_write(op, had.as_ref().map(|(_, data)| data), &params).map_err(|_| ViewContractErrorCode::Invalid)?;
            rows.insert(id.clone(), (now + 1, after.clone()));
            Ok(ProviderRow { id, rev: (now + 1).to_string(), data: Value::Object(after) })
        })
    }
}
