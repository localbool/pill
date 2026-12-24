//! What a node's leased Antigravity accounts used, told pill-router's
//! grant broker (`POST /v1/grants/antigravity/feedback` with
//! `outcome: "usage"`), where its `/v1/capabilities` says it takes it
//! (`grant_feedback_usage`).
//!
//! The usage comes from what the hub newly counted of a node's batch, one
//! event per request ([`crate::usage::Requests::import_leased`]): each
//! request once, an answer that grew by what it grew, never a batch given
//! again. Each event is matched to the lease that served it on its own
//! node's lease timeline (every lease handed to that node, in order:
//! [`Grants::note_in_timeline`]), never another node's: of the leases of
//! its account whose time covers it (give or take
//! [`crate::usage::LEASED_USAGE_AHEAD_MS`]), of whichever broker, one of its model, its
//! effort aside ([`pill_proto::catalog::split_effort`]: a transcript's
//! `gemini-4-neon` is the lease's `gemini-4-neon-high`; `unknown` says
//! nothing of it), the latest handed by the time it ended, else the
//! earliest handed in the minutes after (a lagging node clock), else the
//! only one there is. Matched to a lease of a broker the hub no longer has
//! (a pill-router changed since), it is unmatched: never told as the next
//! best lease of another broker. Matched, it is told with
//! that lease's token (the router keys its ledger by its digest) and the
//! model it was leased for, the router's own name for it, so usage lands
//! where the lease's limits do. Unmatched (the hub restarted, the lease
//! went out of the timeline, or more than one could be it), it is told by
//! its account alone: no token and no model. A model is never told without
//! its lease's token, and never the transcript's.
//!
//! The brokers the hub has now are the workspace's pill-router as it is
//! now and the broker the environment names
//! (`PILL_HUB_ANTIGRAVITY_GRANT_BROKER_URL`). Each event matched is
//! told to the broker that leased it, with the key it leased with, where
//! that broker takes usage reports, and to no other. One unmatched is told
//! only where a single router can be it: one broker alone, or both at the
//! same address; with two routers at two addresses it is not told (it may
//! be either's).
//!
//! Events told the same way (broker, account, model, token) go as one report, whose
//! `report_id` ([`report_id`]) is the same however often it is sent, which
//! the router keeps once: one it did not take (it could not be reached, or
//! answered 408, 429 or 5xx) is sent again a bounded number of times
//! ([`super::FEEDBACK_RETRY_BACKOFF`]) while its broker is still the one
//! it was meant for, then let go (logged); each broker's reports go apart
//! from the other's, so one slow to take them never holds the other's. A usage report says nothing of
//! the account's health: it never spoils a lease, never leaves an account
//! out of a lease, and stays apart from failed turns' reports and their
//! queue.

use std::sync::atomic::Ordering;
use std::sync::Arc;

use pill_proto::wire::TurnGrant;
use pill_proto::{Millis, NodeId};
use serde_json::json;
use sha2::{Digest, Sha256};

use super::{lock, same_router, slot_current, BrokerSlot, Grants, LeaseSource, LedgerEntry};
use crate::grant_broker::{node_session, Broker, FeedbackError, LeaseUsage, UsageReport};
use crate::usage::{LeasedBatch, LeasedEvent, LEASED_USAGE_AHEAD_MS};

/// The most batches of usage on their way to the broker at once; past it,
/// a batch is let go (logged).
pub const MOST_USAGE_BATCHES: usize = 16;
/// How long after it lapsed a lease stays on its node's timeline.
pub const TIMELINE_KEPT_MS: Millis = 12 * 3_600_000;
/// The most leases a node's timeline keeps; past it, the oldest go.
pub const TIMELINE_MOST: usize = 128;

/// A lease handed to a node, as its timeline keeps it. `Debug` never shows
/// its token.
#[derive(Clone)]
pub(super) struct TimelineEntry {
    fetched_at: Millis,
    expires_at: Millis,
    account_id: String,
    /// The model it was leased for: the router's own name for it.
    model: Option<String>,
    access_token: String,
    source: LeaseSource,
}

impl std::fmt::Debug for TimelineEntry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TimelineEntry").field("fetched_at", &self.fetched_at).field("expires_at", &self.expires_at).field("account_id", &self.account_id).field("model", &self.model).field("source", &self.source).finish_non_exhaustive()
    }
}

/// What an event was served on, as its node's timeline says.
#[derive(Debug, PartialEq, Eq)]
enum Served {
    /// A lease of a broker the hub has now (`source`): its token, and the
    /// model it was leased for.
    Lease { source: LeaseSource, token: String, model: Option<String> },
    /// None that can be told apart: told by its account alone, where a
    /// single router can be it.
    Unmatched,
}

/// Whether a lease for `leased` served a transcript's `said`: the same
/// base model, effort aside, case aside. A transcript that names none, or
/// `unknown`, says nothing against any.
fn same_model(leased: Option<&str>, said: Option<&str>) -> bool {
    let Some(said) = said.map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("unknown")) else { return true };
    let Some(leased) = leased.map(str::trim).filter(|l| !l.is_empty()) else { return false };
    let base = |m: &str| pill_proto::catalog::split_effort(m).0.to_ascii_lowercase();
    base(leased) == base(said)
}

/// A report's `report_id`: the SHA-256, in 64 hex characters, of every part
/// of what it is told as and of what it says, nothing that changes with
/// time: so the same report each time the batch is told, and two reports
/// of one batch never the same.
#[allow(clippy::too_many_arguments)]
pub fn report_id(node: &str, epoch: &str, upto: u64, account_id: &str, model: Option<&str>, token_digest: Option<&str>, start: Millis, end: Millis, usage: &LeaseUsage) -> String {
    let said = json!(["pill-lease-usage/2", node, epoch, upto, account_id, model, token_digest, start, end, [usage.input, usage.output, usage.cache_read, usage.cache_write, usage.reasoning, usage.requests]]);
    Sha256::digest(said.to_string().as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Events told the same way, as one report is made of them.
struct Group {
    /// The broker it is told to: the one that leased it.
    source: LeaseSource,
    account_id: String,
    model: Option<String>,
    token: Option<String>,
    usage: LeaseUsage,
    start: Millis,
    end: Millis,
}

impl Group {
    fn add(&mut self, event: &LeasedEvent) {
        let (u, e) = (&mut self.usage, &event.usage);
        u.input = u.input.saturating_add(e.input);
        u.output = u.output.saturating_add(e.output);
        u.cache_read = u.cache_read.saturating_add(e.cache_read);
        u.cache_write = u.cache_write.saturating_add(e.cache_write);
        u.reasoning = u.reasoning.saturating_add(e.reasoning);
        u.requests = u.requests.saturating_add(e.requests);
        self.start = self.start.min(event.at);
        self.end = self.end.max(event.at);
    }
}

impl Grants {
    /// Keeps a lease handed to its node on the node's timeline: the same
    /// lease handed again (the same account, token, model and broker)
    /// stretches its entry; any other is added after it. Those lapsed more
    /// than [`TIMELINE_KEPT_MS`] ago go, and past [`TIMELINE_MOST`] the
    /// oldest.
    pub(super) fn note_in_timeline(&self, entry: &LedgerEntry) {
        let noted = TimelineEntry { fetched_at: entry.fetched_at, expires_at: entry.expires_at, account_id: entry.lease.account_id.clone(), model: entry.model.clone(), access_token: entry.lease.access_token.clone(), source: entry.source };
        let mut timelines = lock(&self.lease_timeline);
        let timeline = timelines.entry(entry.node.clone()).or_default();
        match timeline.back_mut() {
            Some(last) if last.account_id == noted.account_id && last.access_token == noted.access_token && last.model == noted.model && last.source == noted.source => {
                last.expires_at = last.expires_at.max(noted.expires_at);
            }
            _ => timeline.push_back(noted),
        }
        let newest = entry.fetched_at;
        timeline.retain(|e| e.expires_at.saturating_add(TIMELINE_KEPT_MS) >= newest);
        while timeline.len() > TIMELINE_MOST {
            timeline.pop_front();
        }
    }

    /// Lets go of each node's leases lapsed more than [`TIMELINE_KEPT_MS`]
    /// before `now` (its usage no longer comes in), and of a node's
    /// timeline once none is left (a sandbox long gone): the upkeep's.
    pub(super) fn prune_timelines(&self, now: Millis) {
        lock(&self.lease_timeline).retain(|_, timeline| {
            timeline.retain(|e| now.saturating_sub(e.expires_at) <= TIMELINE_KEPT_MS);
            !timeline.is_empty()
        });
    }

    /// Tells the grant brokers what `node`'s leased Antigravity accounts
    /// used in `batch` ([module docs](self)), one report per broker,
    /// account, model and token, each to the broker that leased it, in the
    /// background and within each report's bounded time: nothing to a
    /// broker that takes no usage reports (`grant_feedback_usage` under 1),
    /// nor where neither the workspace's pill-router (connected and on) nor
    /// the environment's broker takes them. One it did not take is sent
    /// again, by the same `report_id`, a bounded number of times. Never
    /// blocks, and never touches a lease, a failed turn or the accounts
    /// left out. The task sending them, where any is sent.
    ///
    /// Only a report the router keeps as it is at `now`
    /// ([`crate::usage::leased_interval_in_window`]): it counts any other
    /// as of now, so it is not sent. Nor one that used nothing. Always
    /// `outcome: "usage"`: a late batch never says a limit again (that is a
    /// failed turn's report alone, [`Grants::report_failed_turn_with`]).
    pub fn report_leased_usage(&self, node: &NodeId, batch: LeasedBatch, now: Millis) -> Option<tokio::task::JoinHandle<()>> {
        if batch.events.is_empty() {
            return None;
        }
        let brokers = Brokers::of(&lock(&self.slot));
        if brokers.taking(&brokers.here).is_none() && brokers.taking(&LeaseSource::Env).is_none() {
            return None;
        }
        let unmatched_to = brokers.unmatched_to();
        let sources = brokers.sources();
        let timeline: Vec<TimelineEntry> = lock(&self.lease_timeline).get(node).map(|t| t.iter().cloned().collect()).unwrap_or_default();
        let mut groups: Vec<Group> = Vec::new();
        for event in batch.events.iter().filter(|e| !e.usage.is_idle() && !e.account_id.trim().is_empty()) {
            let (source, token, model) = match served(&timeline, event, &sources) {
                Served::Lease { source, token, model } => (source, Some(token), model),
                // Told by its account alone, where a single router can
                // be it; with two, it may be either's.
                Served::Unmatched => match unmatched_to {
                    Some(source) => (source, None, None),
                    None => continue,
                },
            };
            // A broker that takes no usage reports is told none: its
            // lease's usage is never told another.
            if brokers.taking(&source).is_none() {
                continue;
            }
            match groups.iter_mut().find(|g| g.source == source && g.account_id == event.account_id && g.model == model && g.token == token) {
                Some(group) => group.add(event),
                None => {
                    let mut group = Group { source, account_id: event.account_id.clone(), model, token, usage: LeaseUsage::default(), start: event.at, end: event.at };
                    group.add(event);
                    groups.push(group);
                }
            }
        }
        let session = node_session(node.as_str());
        let reports: Vec<(LeaseSource, Arc<Broker>, UsageReport)> = groups
            .into_iter()
            .filter(|g| !g.usage.is_idle() && crate::usage::leased_interval_in_window(g.start, g.end, now))
            .filter_map(|g| {
                let broker = brokers.taking(&g.source)?;
                let digest = g.token.as_deref().map(TurnGrant::token_digest_of);
                let report_id = report_id(node.as_str(), &batch.epoch, batch.upto, &g.account_id, g.model.as_deref(), digest.as_deref(), g.start, g.end, &g.usage);
                Some((g.source, broker, UsageReport { account_id: g.account_id, access_token: g.token, model: g.model, session: session.clone(), node: node.to_string(), usage: g.usage, interval_start: g.start, interval_end: g.end, report_id }))
            })
            .collect();
        if reports.is_empty() {
            return None;
        }
        let runtime = tokio::runtime::Handle::try_current().ok()?;
        let batches = self.usage_batches.clone();
        if batches.fetch_add(1, Ordering::AcqRel) >= MOST_USAGE_BATCHES {
            batches.fetch_sub(1, Ordering::AcqRel);
            eprintln!("pill-hub: too many usage reports wait for their grant brokers; {} of node {node} let go", reports.len());
            return None;
        }
        // Counted done however the task ends, polled or not.
        let done = Done(batches);
        let (backoff, slot) = (self.feedback.backoff(), self.slot.clone());
        // Each broker's reports apart (two at most: pill-router's and the
        // environment's), side by side: one broker's retries never hold
        // the other's reports.
        let (here, elsewhere): (Vec<_>, Vec<_>) = reports.into_iter().partition(|(source, _, _)| *source == brokers.here);
        Some(runtime.spawn(async move {
            let _done = done;
            tokio::join!(send_each(&here, &backoff, &slot), send_each(&elsewhere, &backoff, &slot));
        }))
    }
}

/// Sends one broker's `reports` in turn, each within its bounded time: one
/// it did not take is sent again after each of `backoff`'s waits while its
/// broker is still the one it was meant for, and never once it changed.
async fn send_each(reports: &[(LeaseSource, Arc<Broker>, UsageReport)], backoff: &[std::time::Duration], slot: &std::sync::Mutex<BrokerSlot>) {
    for (source, broker, report) in reports {
        // Its broker changed since: never told another's usage.
        if !slot_current(slot, source) {
            continue;
        }
        // Logged where it fails, never with the token.
        if !matches!(broker.usage(report).await, Err(FeedbackError::Retryable(_))) {
            continue;
        }
        let mut settled = false;
        for (n, wait) in backoff.iter().enumerate() {
            let jitter = crate::runner::spread(&report.report_id, n as u32, u64::try_from(wait.as_millis() / 5).unwrap_or(u64::MAX));
            tokio::time::sleep(*wait + jitter).await;
            if !slot_current(slot, source) {
                settled = true;
                break;
            }
            if !matches!(broker.usage(report).await, Err(FeedbackError::Retryable(_))) {
                settled = true;
                break;
            }
        }
        if !settled {
            eprintln!("pill-hub: the usage of a lease of `{}` was not reported after {} tries; let go", report.account_id, backoff.len() + 1);
        }
    }
}

/// The grant brokers as the hub has them as a batch is told: the
/// workspace's pill-router's (connected and on, at its generation `here`)
/// and the environment's.
struct Brokers {
    configured: Option<Arc<Broker>>,
    here: LeaseSource,
    env: Option<Arc<Broker>>,
}

impl Brokers {
    fn of(slot: &BrokerSlot) -> Brokers {
        Brokers { configured: slot.configured.clone(), here: LeaseSource::PillRouter { generation: slot.generation }, env: slot.env_fallback.clone() }
    }

    /// The sources a lease may be matched to: the brokers there are now.
    fn sources(&self) -> Vec<LeaseSource> {
        let mut sources = Vec::with_capacity(2);
        if self.configured.is_some() {
            sources.push(self.here);
        }
        if self.env.is_some() {
            sources.push(LeaseSource::Env);
        }
        sources
    }

    /// The broker a lease of `source` was leased from, where it takes
    /// usage reports: none for a pill-router changed since.
    fn taking(&self, source: &LeaseSource) -> Option<Arc<Broker>> {
        let broker = match source {
            LeaseSource::Env => self.env.as_ref(),
            LeaseSource::PillRouter { .. } if *source == self.here => self.configured.as_ref(),
            LeaseSource::PillRouter { .. } => None,
        };
        broker.filter(|b| b.takes_usage()).cloned()
    }

    /// Where usage matched to no lease is told: the one broker there is, or
    /// of two at the same router's address the one that takes usage
    /// reports (pill-router's first); none with two routers at two
    /// addresses (it may be either's), or where the one it would go to
    /// takes none.
    fn unmatched_to(&self) -> Option<LeaseSource> {
        let to = match (&self.configured, &self.env) {
            (Some(_), None) => Some(self.here),
            (None, Some(_)) => Some(LeaseSource::Env),
            (Some(configured), Some(env)) if same_router(configured.url(), env.url()) => [self.here, LeaseSource::Env].into_iter().find(|s| self.taking(s).is_some()),
            _ => None,
        };
        to.filter(|source| self.taking(source).is_some())
    }
}

/// The lease on `timeline` (a node's) that served `event` ([module
/// docs](self)): of the leases of its account covering its time, of
/// whichever broker, of its model the latest handed by the time it ended,
/// else the earliest handed in the minutes after (a node's clock behind
/// the hub's makes a request look as if it ended before the lease it ran
/// on was handed); of none of its model, the only one handed by then, else
/// the only one covering it; else none. The lease found is it only where
/// it is of a broker there is now (`sources`: pill-router at its
/// generation now, the environment's); of one changed since, none: its
/// usage is never told as another broker's lease that served it less well.
fn served(timeline: &[TimelineEntry], event: &LeasedEvent, sources: &[LeaseSource]) -> Served {
    let covers = |e: &&TimelineEntry| e.account_id == event.account_id && e.fetched_at.saturating_sub(LEASED_USAGE_AHEAD_MS) <= event.at && event.at <= e.expires_at.saturating_add(LEASED_USAGE_AHEAD_MS);
    let covering: Vec<&TimelineEntry> = timeline.iter().filter(covers).filter(|e| !e.access_token.trim().is_empty()).collect();
    // Its model first: a lease of another model handed before it never
    // outranks one of its own handed just after (a lagging node clock).
    // Of its model, one handed before the request ended is the one it ran
    // on; one handed after it (a renewal, another effort) only where none
    // was, the nearest.
    let of_model = || covering.iter().copied().filter(|e| same_model(e.model.as_deref(), event.model_raw.as_deref()));
    let started = |e: &&TimelineEntry| e.fetched_at <= event.at;
    let lease = if let Some(lease) = of_model().filter(started).max_by_key(|e| e.fetched_at) {
        lease
    } else if let Some(lease) = of_model().filter(|e| !started(e)).min_by_key(|e| e.fetched_at) {
        lease
    } else {
        let handed: Vec<&TimelineEntry> = covering.iter().copied().filter(started).collect();
        match (&handed[..], &covering[..]) {
            ([only], _) | ([], [only]) => *only,
            _ => return Served::Unmatched,
        }
    };
    if !sources.contains(&lease.source) {
        return Served::Unmatched;
    }
    Served::Lease { source: lease.source, token: lease.access_token.clone(), model: lease.model.clone().filter(|m| !m.trim().is_empty()) }
}

/// Counts a batch done, however its task ends.
struct Done(Arc<std::sync::atomic::AtomicUsize>);

impl Drop for Done {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::grant_broker::{tests::lease, Broker, BrokerSettings, LeaseRequest, LeaseUsage};
    use crate::usage::LEASED_USAGE_OLDEST_MS;
    use pill_proto::Millis;
    use serde_json::{json, Value};
    use std::sync::Mutex;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const NOW: Millis = 1_800_000_000_000;
    const HOUR: Millis = 3_600_000;

    /// A stand-in pill-router: answers each request with the next of
    /// `statuses` (the last again once they run out), noting each
    /// request's path and JSON body.
    struct Stub {
        url: String,
        took: Arc<Mutex<Vec<(String, Value)>>>,
    }

    impl Stub {
        async fn start(statuses: Vec<u16>) -> Stub {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let took = Arc::new(Mutex::new(Vec::new()));
            let statuses = Arc::new(Mutex::new(std::collections::VecDeque::from(statuses)));
            let noted = took.clone();
            tokio::spawn(async move {
                while let Ok((mut stream, _)) = listener.accept().await {
                    let (noted, statuses) = (noted.clone(), statuses.clone());
                    tokio::spawn(async move {
                        let mut read = Vec::new();
                        let mut chunk = [0u8; 4096];
                        let head_end = loop {
                            let Ok(n) = stream.read(&mut chunk).await else { return };
                            if n == 0 {
                                return;
                            }
                            read.extend_from_slice(&chunk[..n]);
                            if let Some(at) = read.windows(4).position(|w| w == b"\r\n\r\n") {
                                break at + 4;
                            }
                        };
                        let head = String::from_utf8_lossy(&read[..head_end]).to_string();
                        let length: usize = head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap_or(0))).unwrap_or(0);
                        while read.len() < head_end + length {
                            let Ok(n) = stream.read(&mut chunk).await else { return };
                            if n == 0 {
                                break;
                            }
                            read.extend_from_slice(&chunk[..n]);
                        }
                        let path = head.split_whitespace().nth(1).unwrap_or_default().to_owned();
                        noted.lock().unwrap().push((path, serde_json::from_slice(&read[head_end..]).unwrap_or(Value::Null)));
                        let status = {
                            let mut statuses = statuses.lock().unwrap();
                            if statuses.len() > 1 { statuses.pop_front().unwrap() } else { statuses.front().copied().unwrap_or(200) }
                        };
                        let body = r#"{"ok":true}"#;
                        let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                        let _ = stream.write_all(reply.as_bytes()).await;
                        let _ = stream.shutdown().await;
                    });
                }
            });
            Stub { url, took }
        }

        fn told(&self) -> Vec<Value> {
            self.took.lock().unwrap().iter().filter(|(path, _)| path == "/v1/grants/antigravity/feedback").map(|(_, body)| body.clone()).collect()
        }
    }

    fn node() -> NodeId {
        NodeId::parse("nod_01JD0000000000000000000001").unwrap()
    }

    fn other_node() -> NodeId {
        NodeId::parse("nod_01JD0000000000000000000002").unwrap()
    }

    /// Grants on the workspace's pill-router at `url`, which takes usage
    /// reports of version `usage` (0: none), sent again after short waits.
    fn on_pill_router(url: &str, usage: u32) -> Grants {
        let grants = Grants::default();
        grants.with_feedback_backoff(vec![Duration::from_millis(10), Duration::from_millis(10)]);
        let status = pill_proto::PillRouterStatus { ok: true, antigravity_broker: true, capabilities_endpoint: true, grant_feedback_usage: usage, ..Default::default() };
        grants.reconfigure_pill_router(Some(&pill_proto::PillRouter { url: url.to_owned(), enabled: true, has_key: false, status: Some(status), models: Default::default() }), None);
        grants
    }

    fn here(grants: &Grants) -> LeaseSource {
        LeaseSource::PillRouter { generation: lock(&grants.slot).generation }
    }

    /// `node` handed a lease of `account` on `token`, of `source`, for
    /// `gemini-4-neon-high`, good for an hour from `at`.
    fn leased(grants: &Grants, node: &NodeId, account: &str, token: &str, source: LeaseSource, at: Millis) {
        leased_for(grants, node, account, token, source, at, Some("gemini-4-neon-high"));
    }

    fn leased_for(grants: &Grants, node: &NodeId, account: &str, token: &str, source: LeaseSource, at: Millis, model: Option<&str>) {
        let request = LeaseRequest { model: model.map(str::to_owned), session: node_session(node.as_str()), exclude_accounts: Vec::new(), source, shared_exclusions: Vec::new(), confirm_only: false };
        grants.lease_taken(node, &request, Ok(lease(account, token, at + HOUR)), at).unwrap();
    }

    /// A request of `account` on `model` (the transcript's) that ended at `at`.
    fn ev(account: &str, model: Option<&str>, at: Millis, requests: u64) -> LeasedEvent {
        LeasedEvent { account_id: account.into(), model_raw: model.map(str::to_owned), at, usage: LeaseUsage { input: 100, output: 40, cache_read: 7, cache_write: 3, reasoning: 0, requests } }
    }

    fn batch(events: Vec<LeasedEvent>) -> LeasedBatch {
        LeasedBatch { epoch: "e1".into(), upto: 7, events }
    }

    /// What the stub was told, each body checked: always `usage`, never a
    /// `reason`, and a model only ever with its lease's token.
    fn told_by(stub: &Stub) -> Vec<Value> {
        let told = stub.told();
        for body in &told {
            assert_eq!(body["outcome"], "usage", "{body}");
            assert!(body.get("reason").is_none() && body.get("retry_after_secs").is_none(), "{body}");
            assert!(body.get("model").is_none() || body.get("access_token").is_some(), "a model without its lease's token: {body}");
            assert!(!body.to_string().contains("\"unknown\""), "{body}");
        }
        told
    }

    /// Nothing at all is sent (no task, no request) to a pill-router whose
    /// capabilities say no usage reports (version 0, or nothing), nor with
    /// none connected; version 1 and any later one take them.
    #[tokio::test]
    async fn no_usage_is_sent_to_a_router_that_does_not_take_it() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 0);
        leased(&grants, &node(), "ag-1", "ya29.one", here(&grants), NOW);
        let one = || batch(vec![ev("ag-1", Some("gemini-4-neon"), NOW - 60_000, 2)]);
        assert!(grants.report_leased_usage(&node(), one(), NOW).is_none());
        assert!(Grants::default().report_leased_usage(&node(), one(), NOW).is_none());
        let on = on_pill_router(&stub.url, 1);
        assert!(on.report_leased_usage(&node(), batch(Vec::new()), NOW).is_none(), "an empty batch");
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(stub.told().is_empty());
        for version in [1, 2] {
            let grants = on_pill_router(&stub.url, version);
            grants.report_leased_usage(&node(), one(), NOW).expect("sent").await.unwrap();
        }
        assert_eq!(told_by(&stub).len(), 2);
    }

    /// A request on the transcript's `gemini-4-neon`, served by the node's
    /// lease for `gemini-4-neon-high`, is told as that lease: its token and
    /// the router's model, top-level, with its `report_id` (of every part of
    /// it), reasoning where any was, and no `reason`.
    #[tokio::test]
    async fn usage_is_told_as_the_lease_that_served_it() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 1);
        leased(&grants, &node(), "ag-1", "ya29.one", here(&grants), NOW - 120_000);
        let mut first = ev("ag-1", Some("gemini-4-neon"), NOW - 60_000, 1);
        first.usage.reasoning = 12;
        let second = ev("ag-1", Some("gemini-4-neon-high"), NOW - 30_000, 1);
        grants.report_leased_usage(&node(), batch(vec![first, second]), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        assert_eq!(told.len(), 1, "one lease, one report: {told:?}");
        let usage = LeaseUsage { input: 200, output: 80, cache_read: 14, cache_write: 6, reasoning: 12, requests: 2 };
        let id = report_id(node().as_str(), "e1", 7, "ag-1", Some("gemini-4-neon-high"), Some(&TurnGrant::token_digest_of("ya29.one")), NOW - 60_000, NOW - 30_000, &usage);
        assert_eq!(
            told[0],
            json!({
                "account_id": "ag-1",
                "access_token": "ya29.one",
                "model": "gemini-4-neon-high",
                "session": format!("node:{}", node()),
                "outcome": "usage",
                "usage": { "input": 200, "output": 80, "cache_read": 14, "cache_write": 6, "reasoning": 12, "requests": 2 },
                "interval_start": NOW - 60_000,
                "interval_end": NOW - 30_000,
                "node": node().to_string(),
                "report_id": id,
            })
        );
    }

    /// A transcript that names its model `unknown` (or none) is told as the
    /// lease it was served on; with no lease of its account known on its
    /// node (the hub restarted, or only another node's), it is told by its
    /// account alone: neither model nor token, never `unknown`, and never
    /// another node's lease.
    #[tokio::test]
    async fn an_unknown_model_takes_its_leases_and_no_lease_tells_neither() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 1);
        let source = here(&grants);
        leased(&grants, &node(), "ag-1", "ya29.one", source, NOW - 120_000);
        leased(&grants, &other_node(), "ag-3", "ya29.three", source, NOW - 120_000);
        let events = vec![ev("ag-1", Some("unknown"), NOW - 60_000, 1), ev("ag-1", None, NOW - 50_000, 1), ev("ag-3", Some("gemini-4-neon"), NOW - 60_000, 1), ev("ag-9", Some("unknown"), NOW - 60_000, 1)];
        grants.report_leased_usage(&node(), batch(events), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        let of = |account: &str| told.iter().find(|b| b["account_id"] == account).unwrap_or_else(|| panic!("{account}: {told:?}")).clone();
        assert_eq!((of("ag-1")["model"].clone(), of("ag-1")["access_token"].clone(), of("ag-1")["usage"]["requests"].clone()), (json!("gemini-4-neon-high"), json!("ya29.one"), json!(2)));
        for account in ["ag-3", "ag-9"] {
            let body = of(account);
            assert!(body.get("model").is_none() && body.get("access_token").is_none(), "{body}");
        }
        assert!(!told.iter().any(|b| b.to_string().contains("ya29.three")), "another node's token is never borrowed");
        assert_eq!(told.len(), 3);
    }

    /// The same token leased again for a second model mid-batch: each
    /// request is told as the lease of its own model, two reports with
    /// their own models and `report_id`s.
    #[tokio::test]
    async fn one_token_leased_for_two_models_tells_two_reports() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 1);
        let source = here(&grants);
        leased_for(&grants, &node(), "ag-1", "ya29.one", source, NOW - 20 * 60_000, Some("gemini-4-neon-high"));
        leased_for(&grants, &node(), "ag-1", "ya29.one", source, NOW - 10 * 60_000, Some("gemini-4-flash-low"));
        let events = vec![ev("ag-1", Some("gemini-4-neon"), NOW - 15 * 60_000, 1), ev("ag-1", Some("gemini-4-flash"), NOW - 5 * 60_000, 1)];
        grants.report_leased_usage(&node(), batch(events), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        assert_eq!(told.len(), 2, "{told:?}");
        let models: Vec<&str> = told.iter().map(|b| b["model"].as_str().unwrap()).collect();
        assert_eq!(models, ["gemini-4-neon-high", "gemini-4-flash-low"]);
        assert!(told.iter().all(|b| b["access_token"] == "ya29.one"));
        assert_ne!(told[0]["report_id"], told[1]["report_id"]);
    }

    /// Rotated since, each request is told as the lease whose time covers
    /// it; of two covering it, neither of its model, it can be neither: by
    /// its account alone. The only one covering it, of another model, is it.
    #[tokio::test]
    async fn each_request_is_told_as_the_lease_whose_time_it_was() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 1);
        let source = here(&grants);
        let t0 = NOW - 3 * HOUR;
        leased(&grants, &node(), "ag-1", "ya29.first", source, t0);
        leased(&grants, &node(), "ag-1", "ya29.second", source, t0 + HOUR);
        leased_for(&grants, &node(), "ag-2", "ya29.low", source, t0 + 2 * HOUR, Some("gemini-4-neon-low"));
        leased_for(&grants, &node(), "ag-2", "ya29.high", source, t0 + 2 * HOUR + 60_000, Some("gemini-4-neon-high"));
        let events = vec![
            ev("ag-1", Some("gemini-4-neon"), t0 + 10 * 60_000, 1),
            ev("ag-1", Some("gemini-4-neon"), t0 + HOUR + 10 * 60_000, 1),
            ev("ag-2", Some("gemini-4-flash"), t0 + 2 * HOUR + 10 * 60_000, 1),
            ev("ag-1", Some("gemini-4-flash"), t0 + 30 * 60_000, 1),
        ];
        grants.report_leased_usage(&node(), batch(events), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        let token_of = |account: &str, start: Millis| told.iter().find(|b| b["account_id"] == account && b["interval_start"] == start).unwrap_or_else(|| panic!("{account} {start}: {told:?}")).get("access_token").cloned();
        assert_eq!(token_of("ag-1", t0 + 10 * 60_000), Some(json!("ya29.first")), "rotated off since: its own lease");
        assert_eq!(token_of("ag-1", t0 + HOUR + 10 * 60_000), Some(json!("ya29.second")));
        assert_eq!(token_of("ag-2", t0 + 2 * HOUR + 10 * 60_000), None, "two could be it, neither of its model");
        // The only lease covering it, though of another model: the first's,
        // so told with it.
        let first = told.iter().find(|b| b["interval_start"] == t0 + 10 * 60_000).unwrap();
        assert_eq!((first["interval_end"].as_i64(), first["usage"]["requests"].as_u64()), (Some(t0 + 30 * 60_000), Some(2)));
        assert_eq!(told.len(), 3, "{told:?}");
    }

    /// A lease of the broker the environment names is never told to
    /// pill-router, nor, while the environment names one at another
    /// address, usage the hub cannot match (it may be that broker's); a
    /// lease of pill-router before it was changed gives neither its token
    /// nor its model.
    #[tokio::test]
    async fn another_brokers_lease_is_never_told_nor_its_token_sent() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 1);
        lock(&grants.slot).env_fallback = Some(Arc::new(Broker::new(BrokerSettings { url: "http://127.0.0.1:1".into(), key: None }, None)));
        leased(&grants, &node(), "ag-env", "ya29.env", LeaseSource::Env, NOW - 120_000);
        assert!(grants.report_leased_usage(&node(), batch(vec![ev("ag-env", None, NOW - 60_000, 1)]), NOW).is_none());
        assert!(grants.report_leased_usage(&node(), batch(vec![ev("ag-none", None, NOW - 60_000, 1)]), NOW).is_none(), "unmatched, with the environment's broker there");
        let grants = on_pill_router(&stub.url, 1);
        leased(&grants, &node(), "ag-old", "ya29.old", here(&grants), NOW - 120_000);
        {
            let mut slot = lock(&grants.slot);
            slot.generation += 1;
            let broker = Arc::new(Broker::pill_router(stub.url.clone(), None));
            broker.set_feedback_usage_version(1);
            slot.configured = Some(broker);
        }
        grants.report_leased_usage(&node(), batch(vec![ev("ag-old", Some("gemini-4-neon"), NOW - 60_000, 1)]), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].get("access_token").is_none() && told[0].get("model").is_none(), "{told:?}");
    }

    /// A report the router did not take (5xx, 429) is sent again, by the
    /// same `report_id`, a bounded number of times, until it is taken; one
    /// refused (4xx) is not. Never once pill-router changed.
    #[tokio::test]
    async fn a_usage_report_not_taken_is_sent_again_by_the_same_report_id() {
        let one = || batch(vec![ev("ag-1", Some("gemini-4-neon"), NOW - 60_000, 3)]);
        let stub = Stub::start(vec![503, 503, 200]).await;
        let grants = on_pill_router(&stub.url, 1);
        leased(&grants, &node(), "ag-1", "ya29.one", here(&grants), NOW - 120_000);
        grants.report_leased_usage(&node(), one(), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        assert_eq!(told.len(), 3, "{told:?}");
        assert!(told.iter().all(|body| *body == told[0]), "the very same report: {told:?}");
        // Never taken: the first and the two again, then let go.
        let stub = Stub::start(vec![503]).await;
        let grants = on_pill_router(&stub.url, 1);
        grants.report_leased_usage(&node(), one(), NOW).expect("sent").await.unwrap();
        assert_eq!(told_by(&stub).len(), 3);
        // Refused: once.
        let stub = Stub::start(vec![400]).await;
        let grants = on_pill_router(&stub.url, 1);
        grants.report_leased_usage(&node(), one(), NOW).expect("sent").await.unwrap();
        assert_eq!(told_by(&stub).len(), 1);
        // pill-router changed while it waited: not sent again.
        let stub = Stub::start(vec![503]).await;
        let grants = on_pill_router(&stub.url, 1);
        grants.with_feedback_backoff(vec![Duration::from_millis(200)]);
        let sending = grants.report_leased_usage(&node(), one(), NOW).expect("sent");
        tokio::time::sleep(Duration::from_millis(100)).await;
        lock(&grants.slot).generation += 1;
        sending.await.unwrap();
        assert_eq!(told_by(&stub).len(), 1);
    }

    /// A report's `report_id` is 64 hex characters, the same for the same
    /// report, and another when any part of it changes.
    #[test]
    fn a_report_id_changes_with_every_part_of_the_report() {
        let usage = LeaseUsage { input: 1, output: 2, cache_read: 3, cache_write: 4, reasoning: 1, requests: 1 };
        let id = |node: &str, epoch: &str, upto: u64, account: &str, model: Option<&str>, digest: Option<&str>, start: Millis, end: Millis, usage: &LeaseUsage| report_id(node, epoch, upto, account, model, digest, start, end, usage);
        let base = id("n", "e", 7, "ag-1", Some("m"), Some("d"), 1, 2, &usage);
        assert!(base.len() == 64 && base.chars().all(|c| c.is_ascii_hexdigit()), "{base}");
        assert_eq!(base, id("n", "e", 7, "ag-1", Some("m"), Some("d"), 1, 2, &usage));
        let mut more = usage;
        more.reasoning += 1;
        let others = [
            id("n2", "e", 7, "ag-1", Some("m"), Some("d"), 1, 2, &usage),
            id("n", "e2", 7, "ag-1", Some("m"), Some("d"), 1, 2, &usage),
            id("n", "e", 8, "ag-1", Some("m"), Some("d"), 1, 2, &usage),
            id("n", "e", 7, "ag-2", Some("m"), Some("d"), 1, 2, &usage),
            id("n", "e", 7, "ag-1", None, Some("d"), 1, 2, &usage),
            id("n", "e", 7, "ag-1", Some("m"), None, 1, 2, &usage),
            id("n", "e", 7, "ag-1", Some("m"), Some("d2"), 1, 2, &usage),
            id("n", "e", 7, "ag-1", Some("m"), Some("d"), 0, 2, &usage),
            id("n", "e", 7, "ag-1", Some("m"), Some("d"), 1, 3, &usage),
            id("n", "e", 7, "ag-1", Some("m"), Some("d"), 1, 2, &more),
        ];
        assert!(others.iter().all(|other| *other != base), "{others:?}");
    }

    /// A usage report, taken, refused or not taken at all, never spoils the
    /// node's lease, never leaves its account out of a lease, and never goes
    /// in failed turns' reports' queue.
    #[tokio::test]
    async fn a_usage_report_never_touches_a_lease_or_the_accounts_left_out() {
        for status in [200, 400, 403, 503] {
            let stub = Stub::start(vec![status]).await;
            let grants = on_pill_router(&stub.url, 1);
            leased(&grants, &node(), "ag-1", "ya29.one", here(&grants), NOW - 120_000);
            grants.report_leased_usage(&node(), batch(vec![ev("ag-1", Some("gemini-4-neon"), NOW - 60_000, 3)]), NOW).expect("sent").await.unwrap();
            let out = lock(&grants.out);
            let leased = out.get(&(node(), "antigravity".to_owned())).and_then(|sent| sent.leased.as_ref()).expect("still out");
            assert!(!leased.spoiled, "{status}");
            drop(out);
            assert!(lock(&grants.recent_failed).is_empty(), "{status}");
            assert!(lock(&grants.failed).is_empty(), "{status}");
            assert!(lock(&grants.feedback.pending).is_empty(), "{status}");
            assert!(lock(&grants.feedback.acked).is_empty(), "{status}");
            assert_eq!(grants.usage_batches.load(Ordering::Acquire), 0, "{status}");
        }
    }

    /// The version of usage reports pill-router takes follows its last
    /// look, as the record has it, with no broker made again and no lease
    /// taken back.
    #[tokio::test]
    async fn the_routers_say_is_taken_up_without_taking_its_leases_back() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 0);
        let generation = here(&grants);
        let broker = lock(&grants.slot).configured.clone().unwrap();
        assert!(!broker.takes_usage());
        let mut pr = lock(&grants.slot).pill_router.clone().unwrap();
        pr.status.as_mut().unwrap().grant_feedback_usage = 2;
        grants.feedback_usage_said(Some(&pr));
        assert!(broker.takes_usage() && broker.feedback_usage_version() == 2);
        assert_eq!(here(&grants), generation, "the same broker");
        grants.reconfigure_pill_router(Some(&pr), None);
        assert!(Arc::ptr_eq(&broker, lock(&grants.slot).configured.as_ref().unwrap()) && broker.takes_usage());
        let mut elsewhere = pr.clone();
        elsewhere.url = "http://127.0.0.1:2".into();
        elsewhere.status.as_mut().unwrap().grant_feedback_usage = 0;
        grants.feedback_usage_said(Some(&elsewhere));
        assert!(broker.takes_usage(), "a look of another address is not taken ahead of its change");
        pr.status.as_mut().unwrap().grant_feedback_usage = 0;
        grants.feedback_usage_said(Some(&pr));
        assert!(!broker.takes_usage());
        pr.status = None;
        grants.feedback_usage_said(Some(&pr));
        assert!(!broker.takes_usage());
        assert_eq!(here(&grants), generation);
    }

    /// Only a report pill-router keeps as it is is sent: begun no more than
    /// seven days ago, ended no more than five minutes ahead.
    #[tokio::test]
    async fn a_report_outside_the_routers_window_is_never_sent() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 1);
        for at in [NOW - LEASED_USAGE_OLDEST_MS - 1, NOW + LEASED_USAGE_AHEAD_MS + 1] {
            assert!(grants.report_leased_usage(&node(), batch(vec![ev("ag-1", None, at, 1)]), NOW).is_none(), "{at}");
        }
        grants.report_leased_usage(&node(), batch(vec![ev("ag-1", None, NOW - LEASED_USAGE_OLDEST_MS, 1), ev("ag-2", None, NOW - LEASED_USAGE_OLDEST_MS - 1, 1)]), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        assert_eq!(told.len(), 1, "{told:?}");
        assert_eq!(told[0]["account_id"], "ag-1");
    }

    /// A request that used nothing is never told; one told late is only
    /// ever `usage`, never a limit said again, and nothing of a failed
    /// turn's.
    #[tokio::test]
    async fn an_idle_request_is_never_told_and_a_late_one_never_says_a_limit() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 1);
        let idle = LeasedEvent { usage: LeaseUsage::default(), ..ev("ag-1", None, NOW - 60_000, 0) };
        assert!(grants.report_leased_usage(&node(), batch(vec![idle.clone()]), NOW).is_none());
        let grown = LeasedEvent { usage: LeaseUsage { output: 9, ..LeaseUsage::default() }, ..ev("ag-1", None, NOW - 60_000, 0) };
        let late = ev("ag-1", None, NOW - 6 * 24 * HOUR, 4);
        grants.report_leased_usage(&node(), batch(vec![idle, grown, late]), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        assert_eq!(told.len(), 1, "{told:?}");
        assert_eq!((told[0]["usage"]["output"].as_u64(), told[0]["usage"]["requests"].as_u64()), (Some(9 + 40), Some(4)));
        assert!(lock(&grants.recent_failed).is_empty() && lock(&grants.failed).is_empty());
    }

    /// A node's timeline keeps each lease handed to it once (handed again,
    /// it is stretched), lets go of those lapsed more than twelve hours,
    /// and keeps at most its bound; each node's apart.
    #[tokio::test]
    async fn a_nodes_lease_timeline_is_bounded_and_its_own() {
        let grants = on_pill_router("http://127.0.0.1:1", 1);
        let source = here(&grants);
        leased(&grants, &node(), "ag-1", "ya29.one", source, NOW);
        leased(&grants, &node(), "ag-1", "ya29.one", source, NOW + 60_000);
        assert_eq!(lock(&grants.lease_timeline)[&node()].len(), 1, "handed again: stretched");
        assert_eq!(lock(&grants.lease_timeline)[&node()][0].expires_at, NOW + 60_000 + HOUR);
        leased(&grants, &other_node(), "ag-2", "ya29.two", source, NOW);
        assert_eq!(lock(&grants.lease_timeline)[&other_node()].len(), 1);
        let later = NOW + HOUR + TIMELINE_KEPT_MS + 120_000;
        leased(&grants, &node(), "ag-3", "ya29.three", source, later);
        assert_eq!(lock(&grants.lease_timeline)[&node()].iter().map(|e| e.account_id.as_str()).collect::<Vec<_>>(), ["ag-3"], "lapsed long ago: gone");
        for n in 0..TIMELINE_MOST + 5 {
            leased(&grants, &node(), &format!("ag-{n}"), &format!("ya29.n{n}"), source, later + n as Millis);
        }
        assert_eq!(lock(&grants.lease_timeline)[&node()].len(), TIMELINE_MOST);
        assert!(!format!("{:?}", lock(&grants.lease_timeline)[&node()]).contains("ya29."), "its token is never shown");
    }

    /// A request that ended in the minutes before its lease was renewed,
    /// or before another effort was leased, is told as the lease it ran on,
    /// not the one handed just after; with none handed before it, the one
    /// handed in the minutes after is it.
    #[tokio::test]
    async fn a_request_just_before_a_renewal_is_told_as_the_lease_it_ran_on() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 1);
        let source = here(&grants);
        let renewed_at = NOW - 10 * 60_000;
        leased_for(&grants, &node(), "ag-1", "ya29.before", source, renewed_at - HOUR + 10 * 60_000, Some("gemini-4-neon-low"));
        leased_for(&grants, &node(), "ag-1", "ya29.after", source, renewed_at, Some("gemini-4-neon-high"));
        leased_for(&grants, &node(), "ag-2", "ya29.only", source, renewed_at, Some("gemini-4-neon-high"));
        let events = vec![ev("ag-1", Some("gemini-4-neon"), renewed_at - 2 * 60_000, 1), ev("ag-1", Some("gemini-4-neon"), renewed_at + 60_000, 1), ev("ag-2", Some("gemini-4-neon"), renewed_at - 2 * 60_000, 1)];
        grants.report_leased_usage(&node(), batch(events), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        let of = |account: &str, start: Millis| told.iter().find(|b| b["account_id"] == account && b["interval_start"] == start).unwrap_or_else(|| panic!("{account} {start}: {told:?}")).clone();
        let before = of("ag-1", renewed_at - 2 * 60_000);
        assert_eq!((before["access_token"].clone(), before["model"].clone()), (json!("ya29.before"), json!("gemini-4-neon-low")), "ran on the lease before the switch");
        let after = of("ag-1", renewed_at + 60_000);
        assert_eq!((after["access_token"].clone(), after["model"].clone()), (json!("ya29.after"), json!("gemini-4-neon-high")));
        assert_eq!(of("ag-2", renewed_at - 2 * 60_000)["access_token"], "ya29.only", "none before it: the one just after");
        assert_eq!(told.len(), 3);
    }

    /// A lease of the request's model handed just after it (by the hub's
    /// clock: the node's lags a minute) outranks one of another model
    /// handed before it; a request of the earlier lease's model stays on it.
    #[tokio::test]
    async fn a_lagging_node_clock_still_tells_a_request_as_the_lease_of_its_model() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 1);
        let source = here(&grants);
        let switched_at = NOW - 10 * 60_000;
        let lag = 60_000;
        leased_for(&grants, &node(), "ag-1", "ya29.neon", source, switched_at - 30 * 60_000, Some("gemini-4-neon-high"));
        leased_for(&grants, &node(), "ag-1", "ya29.flash", source, switched_at, Some("gemini-4-flash-high"));
        // Both ended 30 seconds after the switch, as the hub would see it.
        let events = vec![ev("ag-1", Some("gemini-4-flash"), switched_at + 30_000 - lag, 1), ev("ag-1", Some("gemini-4-neon"), switched_at + 30_000 - lag - 1, 1)];
        grants.report_leased_usage(&node(), batch(events), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        let of = |start: Millis| told.iter().find(|b| b["interval_start"] == start).unwrap_or_else(|| panic!("{start}: {told:?}")).clone();
        let flash = of(switched_at + 30_000 - lag);
        assert_eq!((flash["access_token"].clone(), flash["model"].clone()), (json!("ya29.flash"), json!("gemini-4-flash-high")), "its model's lease, though handed after it by the hub's clock");
        let neon = of(switched_at + 30_000 - lag - 1);
        assert_eq!((neon["access_token"].clone(), neon["model"].clone()), (json!("ya29.neon"), json!("gemini-4-neon-high")));
        assert_eq!(told.len(), 2, "{told:?}");
    }

    /// With none of its model handed before it, of those handed in the
    /// minutes after, the nearest is the one it ran on.
    #[tokio::test]
    async fn of_its_models_leases_handed_just_after_a_request_the_nearest_is_told() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 1);
        let source = here(&grants);
        let at = NOW - 10 * 60_000;
        leased_for(&grants, &node(), "ag-1", "ya29.near", source, at + 60_000, Some("gemini-4-neon-low"));
        leased_for(&grants, &node(), "ag-1", "ya29.far", source, at + 180_000, Some("gemini-4-neon-high"));
        grants.report_leased_usage(&node(), batch(vec![ev("ag-1", Some("gemini-4-neon"), at, 1)]), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        assert_eq!(told.len(), 1, "{told:?}");
        assert_eq!((told[0]["access_token"].clone(), told[0]["model"].clone()), (json!("ya29.near"), json!("gemini-4-neon-low")), "the nearest after it");
    }

    /// A node's lease timeline is let go by the upkeep once every lease on
    /// it lapsed twelve hours ago, and at once when the node is forgotten.
    #[tokio::test]
    async fn a_gone_nodes_lease_timeline_is_let_go() {
        let grants = on_pill_router("http://127.0.0.1:1", 1);
        let source = here(&grants);
        leased(&grants, &node(), "ag-1", "ya29.one", source, NOW);
        leased(&grants, &other_node(), "ag-2", "ya29.two", source, NOW);
        let later = NOW + HOUR + TIMELINE_KEPT_MS;
        let _ = grants.keep_up(None, &pill_proto::Routing::default(), &[], later).await;
        assert!(lock(&grants.lease_timeline).contains_key(&node()), "not yet: lapsed just twelve hours ago");
        let _ = grants.keep_up(None, &pill_proto::Routing::default(), &[], later + 1).await;
        assert!(lock(&grants.lease_timeline).is_empty(), "lapsed past twelve hours: let go whole");
        leased(&grants, &node(), "ag-3", "ya29.three", source, later);
        leased(&grants, &other_node(), "ag-4", "ya29.four", source, later);
        grants.forget_node(&node());
        assert!(!lock(&grants.lease_timeline).contains_key(&node()), "forgotten: its tokens go now");
        assert!(lock(&grants.lease_timeline).contains_key(&other_node()), "another node's stays");
    }

    /// Grants on the environment's broker at `url` alone, which takes usage
    /// reports of version `usage` (0: none), sent again after short waits.
    fn on_env_broker(url: &str, usage: u32) -> Grants {
        let grants = Grants::default();
        grants.with_feedback_backoff(vec![Duration::from_millis(10), Duration::from_millis(10)]);
        let broker = Broker::new(BrokerSettings { url: url.to_owned(), key: None }, None);
        broker.set_feedback_usage_version(usage);
        lock(&grants.slot).env_fallback = Some(Arc::new(broker));
        grants
    }

    /// A lease of the environment's broker, where it takes usage reports, is
    /// told to it as that lease (its token, the router's model, its
    /// `report_id`); usage matched to no lease is told it by its account
    /// alone, it being the one broker there is.
    #[tokio::test]
    async fn an_env_brokers_lease_is_told_to_it_where_it_takes_usage() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_env_broker(&stub.url, 1);
        leased(&grants, &node(), "ag-env", "ya29.env", LeaseSource::Env, NOW - 120_000);
        let events = vec![ev("ag-env", Some("gemini-4-neon"), NOW - 60_000, 1), ev("ag-none", Some("gemini-4-neon"), NOW - 60_000, 1)];
        grants.report_leased_usage(&node(), batch(events), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        assert_eq!(told.len(), 2, "{told:?}");
        let of = |account: &str| told.iter().find(|b| b["account_id"] == account).unwrap_or_else(|| panic!("{account}: {told:?}")).clone();
        let env = of("ag-env");
        let usage = LeaseUsage { input: 100, output: 40, cache_read: 7, cache_write: 3, reasoning: 0, requests: 1 };
        let id = report_id(node().as_str(), "e1", 7, "ag-env", Some("gemini-4-neon-high"), Some(&TurnGrant::token_digest_of("ya29.env")), NOW - 60_000, NOW - 60_000, &usage);
        assert_eq!((env["access_token"].clone(), env["model"].clone(), env["report_id"].clone()), (json!("ya29.env"), json!("gemini-4-neon-high"), json!(id)));
        let none = of("ag-none");
        assert!(none.get("access_token").is_none() && none.get("model").is_none(), "{none}");
    }

    /// The environment's broker taking no usage reports (version 0) is told
    /// none: no task, no request, its lease's or any other.
    #[tokio::test]
    async fn an_env_broker_that_takes_no_usage_is_told_none() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_env_broker(&stub.url, 0);
        leased(&grants, &node(), "ag-env", "ya29.env", LeaseSource::Env, NOW - 120_000);
        let events = vec![ev("ag-env", Some("gemini-4-neon"), NOW - 60_000, 1), ev("ag-none", None, NOW - 60_000, 1)];
        assert!(grants.report_leased_usage(&node(), batch(events), NOW).is_none());
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(stub.told().is_empty());
    }

    /// pill-router and the environment's broker at two addresses, both
    /// taking usage reports: each lease's usage is told to the broker that
    /// leased it alone, never its token to the other; usage matched to no
    /// lease is told to neither (it may be either's).
    #[tokio::test]
    async fn two_routers_are_each_told_their_own_leases_and_neither_the_unmatched() {
        let (router, env_stub) = (Stub::start(vec![200]).await, Stub::start(vec![200]).await);
        let grants = on_pill_router(&router.url, 1);
        let env = Broker::new(BrokerSettings { url: env_stub.url.clone(), key: None }, None);
        env.set_feedback_usage_version(1);
        lock(&grants.slot).env_fallback = Some(Arc::new(env));
        leased(&grants, &node(), "ag-pr", "ya29.pr", here(&grants), NOW - 120_000);
        leased(&grants, &node(), "ag-env", "ya29.env", LeaseSource::Env, NOW - 120_000);
        let events = vec![ev("ag-pr", Some("gemini-4-neon"), NOW - 60_000, 1), ev("ag-env", Some("gemini-4-neon"), NOW - 50_000, 1), ev("ag-none", None, NOW - 40_000, 1)];
        grants.report_leased_usage(&node(), batch(events), NOW).expect("sent").await.unwrap();
        let (to_router, to_env) = (told_by(&router), told_by(&env_stub));
        assert_eq!(to_router.iter().map(|b| (b["account_id"].clone(), b["access_token"].clone())).collect::<Vec<_>>(), [(json!("ag-pr"), json!("ya29.pr"))], "{to_router:?}");
        assert_eq!(to_env.iter().map(|b| (b["account_id"].clone(), b["access_token"].clone())).collect::<Vec<_>>(), [(json!("ag-env"), json!("ya29.env"))], "{to_env:?}");
        // The environment's broker taking none: its lease's usage is told
        // no one, pill-router's still told it.
        let (router, env_stub) = (Stub::start(vec![200]).await, Stub::start(vec![200]).await);
        let grants = on_pill_router(&router.url, 1);
        lock(&grants.slot).env_fallback = Some(Arc::new(Broker::new(BrokerSettings { url: env_stub.url.clone(), key: None }, None)));
        leased(&grants, &node(), "ag-pr", "ya29.pr", here(&grants), NOW - 120_000);
        leased(&grants, &node(), "ag-env", "ya29.env", LeaseSource::Env, NOW - 120_000);
        let events = vec![ev("ag-pr", Some("gemini-4-neon"), NOW - 60_000, 1), ev("ag-env", Some("gemini-4-neon"), NOW - 50_000, 1)];
        grants.report_leased_usage(&node(), batch(events), NOW).expect("sent").await.unwrap();
        assert_eq!(told_by(&router).iter().map(|b| b["account_id"].clone()).collect::<Vec<_>>(), [json!("ag-pr")]);
        assert!(env_stub.told().is_empty());
    }

    /// pill-router and the environment's broker at the same router's
    /// address: usage matched to no lease is one router's, told once.
    #[tokio::test]
    async fn one_router_at_both_addresses_is_told_the_unmatched_once() {
        let stub = Stub::start(vec![200]).await;
        let grants = on_pill_router(&stub.url, 1);
        lock(&grants.slot).env_fallback = Some(Arc::new(Broker::new(BrokerSettings { url: stub.url.clone(), key: None }, None)));
        // The upkeep's look at the record: the environment's broker takes
        // up pill-router's, the same router's.
        let pr = lock(&grants.slot).pill_router.clone();
        grants.feedback_usage_said(pr.as_ref());
        assert!(grants.broker().unwrap().takes_usage());
        leased(&grants, &node(), "ag-env", "ya29.env", LeaseSource::Env, NOW - 120_000);
        grants.report_leased_usage(&node(), batch(vec![ev("ag-none", None, NOW - 60_000, 1), ev("ag-env", None, NOW - 60_000, 1)]), NOW).expect("sent").await.unwrap();
        let told = told_by(&stub);
        assert_eq!(told.len(), 2, "{told:?}");
        let none = told.iter().find(|b| b["account_id"] == "ag-none").expect("the unmatched");
        assert!(none.get("access_token").is_none(), "{none}");
        // The environment's broker shares pill-router's look of the same
        // router: its own lease told to it with its token.
        let env = told.iter().find(|b| b["account_id"] == "ag-env").expect("the env lease");
        assert_eq!(env["access_token"], "ya29.env");
    }

    /// Grants on pill-router at `router` and the environment's broker at
    /// `env`, both taking usage reports.
    fn on_two_routers(router: &str, env: &str) -> Grants {
        let grants = on_pill_router(router, 1);
        let broker = Broker::new(BrokerSettings { url: env.to_owned(), key: None }, None);
        broker.set_feedback_usage_version(1);
        lock(&grants.slot).env_fallback = Some(Arc::new(broker));
        grants
    }

    /// A request whose best lease is pill-router's from before it was
    /// changed is not told as the environment's broker's lease of the same
    /// account that served it less well: it is unmatched, so with two
    /// routers at two addresses told to neither. One the environment's
    /// lease is best for is still told to it, with its token.
    #[tokio::test]
    async fn a_changed_routers_lease_never_falls_back_to_the_env_brokers() {
        let (router, env_stub) = (Stub::start(vec![200]).await, Stub::start(vec![200]).await);
        let grants = on_two_routers(&router.url, &env_stub.url);
        leased(&grants, &node(), "ag-1", "ya29.env", LeaseSource::Env, NOW - 30 * 60_000);
        leased(&grants, &node(), "ag-1", "ya29.old", here(&grants), NOW - 10 * 60_000);
        {
            let mut slot = lock(&grants.slot);
            slot.generation += 1;
            let broker = Arc::new(Broker::pill_router(router.url.clone(), None));
            broker.set_feedback_usage_version(1);
            slot.configured = Some(broker);
        }
        // Ran on the old pill-router lease (the latest of its model handed
        // by then); and one before it was handed, on the environment's.
        let events = vec![ev("ag-1", Some("gemini-4-neon"), NOW - 5 * 60_000, 1), ev("ag-1", Some("gemini-4-neon"), NOW - 25 * 60_000, 1)];
        grants.report_leased_usage(&node(), batch(events), NOW).expect("sent").await.unwrap();
        let to_env = told_by(&env_stub);
        assert_eq!(to_env.len(), 1, "{to_env:?}");
        let env = &to_env[0];
        assert_eq!((env["access_token"].clone(), env["interval_start"].clone(), env["interval_end"].clone(), env["usage"]["requests"].clone()), (json!("ya29.env"), json!(NOW - 25 * 60_000), json!(NOW - 25 * 60_000), json!(1)), "the later request is not the environment's broker's");
        assert!(router.told().is_empty(), "the old lease's usage may be either router's");
        assert!(!to_env.iter().chain(router.told().iter()).any(|b| b.to_string().contains("ya29.old")));
    }

    /// One broker slow to take its reports (retried) never holds the
    /// other's: each is sent at once.
    #[tokio::test]
    async fn one_brokers_retries_never_hold_the_others_reports() {
        let (router, env_stub) = (Stub::start(vec![200]).await, Stub::start(vec![503]).await);
        let grants = on_two_routers(&router.url, &env_stub.url);
        grants.with_feedback_backoff(vec![Duration::from_millis(600)]);
        leased(&grants, &node(), "ag-env", "ya29.env", LeaseSource::Env, NOW - 120_000);
        leased(&grants, &node(), "ag-pr", "ya29.pr", here(&grants), NOW - 120_000);
        let events = vec![ev("ag-env", Some("gemini-4-neon"), NOW - 60_000, 1), ev("ag-pr", Some("gemini-4-neon"), NOW - 50_000, 1)];
        let sending = grants.report_leased_usage(&node(), batch(events), NOW).expect("sent");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(told_by(&router).len(), 1, "pill-router told while the environment's broker waits to be told again");
        assert!(!sending.is_finished());
        sending.await.unwrap();
        assert_eq!(told_by(&env_stub).len(), 2, "the first and once again");
        assert_eq!(told_by(&router).len(), 1);
    }
}
