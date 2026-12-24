//! Connections checked on their nodes, as the record changes and on the
//! slow tick (`crate::follow`).
//!
//! - **What.** A CLI (present, and its health probe when it has one) or an
//!   MCP server. A reader is not checked here: its check comes with reading
//!   through it, so it is left as it is. A health probe a thread wrote runs
//!   only once the member or the hub has written that version: until then
//!   the connection waits in test, and nothing it names is run.
//! - **When.** While the hub is running. A connection in `test` (just made,
//!   updated to a new version, or asked to be tested) is checked at once,
//!   once per version and revision, again after [`RETRY`] when its node did
//!   not answer. One that is `ok`, `failing` or `sign_in` is checked again
//!   on the slow tick once its last check is [`CHECK_EVERY`] old; a good
//!   MCP server only once it is [`MCP_CHECK_EVERY`] old, so a server started
//!   as a command is not started again every few minutes; an MCP server
//!   signed out for [`SIGN_IN_PATIENCE`] only once it is
//!   [`SIGNED_OUT_CHECK_EVERY`] old, so one nobody signs in to is not
//!   started all day. A `broken` one is never checked by itself: only a new
//!   version, or a test asked for, checks it again.
//! - **Where.** On a node that serves the connection's reach, as its places
//!   say (R4: a node with no place serves everything not sealed off), at a
//!   place that is on ([`serves`]: all of its sealed work, and some of its
//!   work that is not sealed); that takes work (running, not paused or off); that is
//!   connected and takes checks (`connection_check`). Its own node, or, for
//!   a kind (`any`, or one whose system says it), one that is no cloud
//!   thread sandbox: first a node that serves the whole reach, at one place
//!   that is on or with no place ([`whole`]), then one that serves some of
//!   it; of each, the lowest id. When the reach names projects, the check
//!   names only those that node serves, and every sealed one
//!   ([`order_projects`]). With none
//!   it waits, and is checked when one comes: a node from before checks is
//!   never asked, and nothing is marked broken for it. A connection on a
//!   revoked or unpaired node, or on one that never serves its reach, is
//!   broken, with no check sent.
//! - **What is kept.** What the node found, fitted to the connection's
//!   state as the record takes it (`hub.connection_checked`): a test ends
//!   `ok`, `sign_in` or `broken`, so a test that fails is `broken` (a test
//!   whose first check fails, a probe that timed out on its first start
//!   included, is checked once more first); later, a check that fails is
//!   `failing`, since the first such check. An answer to
//!   a check sent before a newer version, or before a test asked since, is
//!   dropped, and the newer check sent.
//!
//! Checks run beside the rest of the hub's own work, a few at a time: one
//! slow node never holds up anything else. Only the node a check was sent to
//! may answer it. Nothing secret is sent or said. The checks under way end
//! with [`Checks`]: a hub demoted by a move (which stops its follow) writes
//! nothing more from them.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pill_proto::command::ConnectionChecked;
use pill_proto::wire::{ConnectionCheckFrame, ConnectionCheckOrder, ConnectionCheckOutcome, CONNECTION_CHECK_FEATURE};
use pill_proto::{
    Actor, Command, Compartment, CompartmentId, Connection, ConnectionBackend, ConnectionId, ConnectionState, HubState, Millis, Node, NodeId, Place, PlaceState,
    Project, ProjectId, ProjectReach, Reach, ReachCtx, Revision, RunsOn, Thread, ThreadId, ThreadReach, Workspace,
};
use tokio::sync::{Notify, Semaphore};
use tokio::task::JoinSet;

use crate::files::{process_nonce, Files};
use crate::nodes::{NodeNow, Nodes};
use crate::record::Record;

/// How old a good, failing or signed-out connection's last check may grow
/// before it is checked again.
pub const CHECK_EVERY: Duration = Duration::from_secs(300);
/// How old a good MCP server's last check may grow before it is checked
/// again: one started as a command is started for each check.
pub const MCP_CHECK_EVERY: Duration = Duration::from_secs(30 * 60);
/// How long an MCP server may stay signed out, as this hub saw it, before
/// it is checked only every [`SIGNED_OUT_CHECK_EVERY`].
pub const SIGN_IN_PATIENCE: Duration = Duration::from_secs(60 * 60);
/// How old a long signed-out MCP server's last check may grow before it is
/// checked again: a test asked for (after signing in) checks it at once.
pub const SIGNED_OUT_CHECK_EVERY: Duration = Duration::from_secs(60 * 60);
/// How long after a check its node did not answer it is tried again.
pub const RETRY: Duration = Duration::from_secs(60);
/// Checks under way at once.
const AT_ONCE: usize = 8;

/// The hub's checks of connections.
pub struct Checks {
    record: Record,
    files: Arc<Files>,
    nodes: Nodes,
    seen: Arc<Mutex<Seen>>,
    room: Arc<Semaphore>,
    woken: Arc<Notify>,
    /// The checks under way, ended when this is dropped.
    under_way: Detached,
}

/// Tasks that end when this is dropped: what is still under way is
/// aborted, so nothing it would write is written after.
#[derive(Default)]
pub struct Detached(Mutex<JoinSet<()>>);

impl Detached {
    fn set(&self) -> std::sync::MutexGuard<'_, JoinSet<()>> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Run `task` until it ends or this is dropped.
    pub fn spawn(&self, task: impl std::future::Future<Output = ()> + Send + 'static) {
        let mut set = self.set();
        // Those that ended are let go here, so the set holds only those
        // under way.
        while set.try_join_next().is_some() {}
        set.spawn(task);
    }

    /// Tasks not yet ended.
    pub fn len(&self) -> usize {
        let mut set = self.set();
        while set.try_join_next().is_some() {}
        set.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// The checks sent, and when.
#[derive(Default)]
pub struct Seen {
    /// Connections being checked now.
    pub(crate) going: HashSet<ConnectionId>,
    /// Each connection's last check sent: its version and revision then,
    /// and when.
    pub(crate) tried: HashMap<ConnectionId, (u32, Revision, Instant)>,
    /// The tests whose first check failed and were checked once more: by
    /// connection, version and revision.
    again: HashSet<(ConnectionId, u32, Revision)>,
    /// The MCP servers signed out, and since when, as this hub saw it.
    signed_out: HashMap<ConnectionId, Millis>,
}

/// A check under way: ended however its task ends, a panic included.
struct Going {
    seen: Arc<Mutex<Seen>>,
    id: ConnectionId,
}

impl Drop for Going {
    fn drop(&mut self) {
        self.seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner).going.remove(&self.id);
    }
}

/// Where a connection is checked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pick {
    Node(NodeId),
    /// It cannot be checked anywhere, for this reason.
    Broken(String),
    /// No node for it now.
    Wait,
}

/// The rows a choice of node is made from.
#[derive(Default)]
pub struct Rows<'a> {
    pub nodes: &'a [Node],
    pub places: &'a [Place],
    /// Each project, with its compartment.
    pub projects: &'a [(ProjectId, Option<CompartmentId>)],
    pub compartments: &'a [Compartment],
    /// The threads connections name in their reach, with their projects.
    pub threads: &'a [(ThreadId, Option<ProjectId>)],
}

/// Whether a node serves a connection's reach.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Serving {
    Yes,
    /// Only at places that are off.
    Off,
    No,
}

impl Checks {
    pub fn new(record: Record, files: Arc<Files>, nodes: Nodes) -> Checks {
        Checks {
            record,
            files,
            nodes,
            seen: Arc::default(),
            room: Arc::new(Semaphore::new(AT_ONCE)),
            woken: Arc::default(),
            under_way: Detached::default(),
        }
    }

    /// Resolves when a check ended, or its node may be asked again: a pass
    /// is due.
    pub async fn woken(&self) {
        self.woken.notified().await
    }

    fn seen(&self) -> std::sync::MutexGuard<'_, Seen> {
        self.seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Start the checks due now. `full`: the slow tick.
    pub async fn pass(&self, full: bool) {
        let read = self
            .record
            .read(|store| {
                let workspace = store.all::<Workspace>()?.into_iter().next();
                let connections = store.all::<Connection>()?;
                // Only the threads a reach names, not every thread.
                let mut named: Vec<ThreadId> = connections
                    .iter()
                    .filter_map(|row| match &row.reach.threads {
                        ThreadReach::Only { threads } => Some(threads.clone()),
                        _ => None,
                    })
                    .flatten()
                    .collect();
                named.sort();
                named.dedup();
                let mut threads = Vec::new();
                for thread in named {
                    if let Some(row) = store.find::<Thread>(thread.as_str())? {
                        threads.push((row.id, row.project));
                    }
                }
                let projects: Vec<(ProjectId, Option<CompartmentId>)> = store.all::<Project>()?.into_iter().map(|row| (row.id, row.compartment)).collect();
                Ok((workspace, connections, store.all::<Node>()?, store.all::<Place>()?, projects, store.all::<Compartment>()?, threads))
            })
            .await;
        let (workspace, connections, nodes, places, projects, compartments, threads) = match read {
            Ok(read) => read,
            Err(why) => {
                eprintln!("pill-hub: the record was not read for its connections: {why}");
                return;
            }
        };
        // Paused or off, nothing starts anywhere.
        if workspace.is_some_and(|workspace| workspace.hub_state != HubState::Running) {
            return;
        }
        let now = self.record.now();
        {
            let mut seen = self.seen();
            seen.tried.retain(|id, _| connections.iter().any(|row| &row.id == id));
            // A test checked once more is let go once it moved on.
            seen.again.retain(|(id, version, rev)| connections.iter().any(|row| &row.id == id && latest(row) == *version && row.rev == *rev));
            signed_out(&mut seen, &connections, now);
        }
        let connected = self.nodes.connected_now();
        let rows = Rows { nodes: &nodes, places: &places, projects: &projects, compartments: &compartments, threads: &threads };
        for row in connections {
            if !checkable(&row) {
                continue;
            }
            let version = latest(&row);
            if !due_jittered(&self.seen(), &row, version, full, now, Instant::now()) {
                continue;
            }
            match pick(&row, &rows, &connected) {
                Pick::Wait => {}
                Pick::Broken(reason) => {
                    let checked = ConnectionChecked { connection: row.id.clone(), version, state: ConnectionState::Broken, reason: Some(reason) };
                    self.seen().tried.insert(row.id.clone(), (version, row.rev, Instant::now()));
                    if let Err(why) = self.record.hub(command_id(&row.id, version), Command::HubConnectionChecked(checked)).await {
                        eprintln!("pill-hub: connection {} was not marked broken: {why:?}", row.id);
                    }
                }
                Pick::Node(node) => {
                    {
                        let mut seen = self.seen();
                        seen.going.insert(row.id.clone());
                        seen.tried.insert(row.id.clone(), (version, row.rev, Instant::now()));
                    }
                    let projects = order_projects(&row.reach, &node, &rows);
                    self.start(row, version, node, projects);
                }
            }
        }
    }

    fn start(&self, row: Connection, version: u32, node: NodeId, projects: Option<Vec<ProjectId>>) {
        let record = self.record.clone();
        let files = self.files.clone();
        let seen = self.seen.clone();
        let going = Going { seen: self.seen.clone(), id: row.id.clone() };
        let room = self.room.clone();
        let woken = self.woken.clone();
        self.under_way.spawn(async move {
            let _room = room.acquire_owned().await;
            let order = ConnectionCheckOrder { id: String::new(), connection: row.id.clone(), version, backend: row.backend.clone(), projects };
            let again = match files.check_connection(&node, order).await {
                Ok(frame) => {
                    keep(&record, &seen, &row.id, version, row.rev, frame).await;
                    false
                }
                Err(why) => {
                    eprintln!("pill-hub: connection {} was not checked on {node}: {why}", row.id);
                    true
                }
            };
            drop(going);
            drop(_room);
            // A pass now picks up what changed while it was checked (a test
            // asked for meanwhile is sent now); one after the pause tries a
            // node that did not answer again.
            woken.notify_one();
            if again {
                tokio::time::sleep(RETRY).await;
                woken.notify_one();
            }
        });
    }
}

/// Whether the hub checks a connection at all: never a reader (its check
/// comes with reading through it), and a CLI's health probe only once the
/// member or the hub wrote its version. A CLI with no probe (it is only
/// looked for) and an MCP server are checked whoever wrote them.
pub fn checkable(row: &Connection) -> bool {
    match &row.backend {
        ConnectionBackend::Reader => false,
        ConnectionBackend::Cli { health_cmd, .. } if !health_cmd.is_empty() => {
            row.reader.versions.last().is_some_and(|version| matches!(version.by, Actor::Member { .. } | Actor::Hub))
        }
        ConnectionBackend::Cli { .. } | ConnectionBackend::Mcp { .. } => true,
    }
}

/// Whether a connection is to be checked now: not while a check of it is
/// under way; in test, a version and revision not checked yet, or after
/// [`RETRY`]; good, failing or signed out, on the slow tick once its last
/// check is [`every`] old; broken, never.
pub fn due(seen: &Seen, row: &Connection, version: u32, full: bool, now: Millis, at: Instant) -> bool {
    due_after(seen, row, version, full, now, at, |base, _| base)
}

/// [`due`] as the hub's pass runs it: a good, failing or signed-out
/// connection's interval moved up to 15% either way by a stable hash of
/// the connection and its cycle (`crate::integrations::health::jittered`),
/// so a restart or a failover checks no herd at once.
pub fn due_jittered(seen: &Seen, row: &Connection, version: u32, full: bool, now: Millis, at: Instant) -> bool {
    due_after(seen, row, version, full, now, at, |base, checked| {
        let cycle = (checked.max(0) as u64) / (base.as_millis() as u64).max(1);
        crate::integrations::health::jittered(base, row.id.as_str(), cycle)
    })
}

/// [`due`], each interval as `wait` gives it from its base and when the
/// connection was last checked.
fn due_after(seen: &Seen, row: &Connection, version: u32, full: bool, now: Millis, at: Instant, wait: impl Fn(Duration, Millis) -> Duration) -> bool {
    if seen.going.contains(&row.id) {
        return false;
    }
    let tried = seen.tried.get(&row.id);
    let rested = tried.is_none_or(|(_, _, when)| at.saturating_duration_since(*when) >= RETRY);
    match row.state {
        ConnectionState::Test => tried.is_none_or(|(v, rev, _)| (*v, *rev) != (version, row.rev)) || rested,
        ConnectionState::Ok | ConnectionState::Failing { .. } | ConnectionState::SignIn => {
            let stale = row.last_checked.is_none_or(|checked| now.saturating_sub(checked) >= wait(every(seen, row, now), checked).as_millis() as Millis);
            full && stale && rested
        }
        ConnectionState::Broken => false,
    }
}

/// How old a connection's last check may grow before the slow tick checks
/// it again: [`MCP_CHECK_EVERY`] for a good MCP server (one started as a
/// command is started anew for each check), else [`CHECK_EVERY`]. A failing
/// or signed-out one is looked at as often as a CLI, so it is seen to come
/// back soon; an MCP server signed out for [`SIGN_IN_PATIENCE`] (nobody
/// signed in to it), only every [`SIGNED_OUT_CHECK_EVERY`].
pub fn every(seen: &Seen, row: &Connection, now: Millis) -> Duration {
    match (&row.backend, &row.state) {
        (ConnectionBackend::Mcp { .. }, ConnectionState::Ok) => MCP_CHECK_EVERY,
        (ConnectionBackend::Mcp { .. }, ConnectionState::SignIn)
            if seen.signed_out.get(&row.id).is_some_and(|since| now.saturating_sub(*since) >= SIGN_IN_PATIENCE.as_millis() as Millis) =>
        {
            SIGNED_OUT_CHECK_EVERY
        }
        _ => CHECK_EVERY,
    }
}

/// Note the MCP servers signed out, and since when: since their last check
/// when first seen so (the check that found it, or, after the hub started
/// again, the latest), else `now`. One that is no longer signed out (signed
/// in, tested, updated, gone) is let go, so it starts over.
pub fn signed_out(seen: &mut Seen, connections: &[Connection], now: Millis) {
    let out = |row: &Connection| matches!(row.backend, ConnectionBackend::Mcp { .. }) && row.state == ConnectionState::SignIn;
    seen.signed_out.retain(|id, _| connections.iter().any(|row| &row.id == id && out(row)));
    for row in connections.iter().filter(|row| out(row)) {
        seen.signed_out.entry(row.id.clone()).or_insert_with(|| row.last_checked.map_or(now, |checked| checked.min(now)));
    }
}

/// Whether an answer to a test is let go and the test checked once more:
/// its first check failed (a probe that timed out included, such as a
/// server fetched on its first start), once per version and revision. The
/// check is due again at once. A second failing check is kept: `broken`.
pub fn once_more(seen: &mut Seen, row: &Connection, version: u32, sent: Revision, outcome: ConnectionCheckOutcome) -> bool {
    if row.state != ConnectionState::Test || outcome != ConnectionCheckOutcome::Failing {
        return false;
    }
    if !seen.again.insert((row.id.clone(), version, sent)) {
        return false;
    }
    seen.tried.remove(&row.id);
    true
}

/// A connection's latest version.
pub(crate) fn latest(row: &Connection) -> u32 {
    row.reader.versions.last().map(|v| v.number).unwrap_or(0)
}

/// A check's command id: this process's nonce ([`process_nonce`]) and a
/// count within it, so a hub started again (as PID 1 in a container,
/// say) never sends an id an earlier one sent.
pub(crate) fn command_id(connection: &ConnectionId, version: u32) -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    format!("connection-check:{connection}:{version}:{}:{}", process_nonce(), NEXT.fetch_add(1, Ordering::Relaxed))
}

/// Whether an answer to a check of `version` sent at revision `sent` still
/// stands for the row as it is now: the version is the latest, and no test
/// was asked for since (a test is answered by its own check).
pub fn answers(row: &Connection, version: u32, sent: Revision) -> bool {
    latest(row) == version && !(row.state == ConnectionState::Test && row.rev != sent)
}

/// What a node found, kept for the connection as it is now: nothing when it
/// is gone, has a newer version, or was asked to be tested since; nothing
/// for a test's first failing check, which is checked once more.
pub(crate) async fn keep(record: &Record, seen: &Mutex<Seen>, connection: &ConnectionId, version: u32, sent: Revision, frame: ConnectionCheckFrame) {
    let id = connection.clone();
    let row = record.read(move |store| store.find::<Connection>(id.as_str())).await;
    let row = match row {
        Ok(Some(row)) => row,
        Ok(None) => return,
        Err(why) => {
            eprintln!("pill-hub: connection {connection} was not read to keep its check: {why}");
            return;
        }
    };
    if !answers(&row, version, sent) {
        return;
    }
    if once_more(&mut seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner), &row, version, sent, frame.outcome) {
        return;
    }
    let Some(state) = fitted(&row.state, frame.outcome, record.now()) else { return };
    // Newly signed out: the owner's assistant is told once, by Pill, as an
    // integration's profile is (`crate::integrations::health`). Never from
    // its test: a connection being set up that needs a sign-in is the
    // member's at hand, not an incident.
    let signed_out = !matches!(row.state, ConnectionState::SignIn | ConnectionState::Test) && state == ConnectionState::SignIn;
    let checked = ConnectionChecked { connection: connection.clone(), version, state, reason: frame.reason };
    if let Err(why) = record.hub(command_id(connection, version), Command::HubConnectionChecked(checked)).await {
        eprintln!("pill-hub: connection {connection}'s check was not kept: {why:?}");
        return;
    }
    if signed_out {
        crate::integrations::health::tell_connection(record, connection).await;
    }
}

/// The state a check's outcome gives a connection in `now_state`: a test
/// ends `ok`, `sign_in` or `broken` (a failing test is `broken`); later, a
/// failing check is `failing` since the first. None for a broken one, which
/// only a new version or a test moves, and for an outcome this hub does not
/// know.
pub fn fitted(now_state: &ConnectionState, outcome: ConnectionCheckOutcome, now: Millis) -> Option<ConnectionState> {
    use ConnectionCheckOutcome as O;
    use ConnectionState as S;
    Some(match (now_state, outcome) {
        (S::Broken, _) | (_, O::Unknown) => return None,
        (_, O::Ok) => S::Ok,
        (_, O::SignIn) => S::SignIn,
        (_, O::Broken) => S::Broken,
        (S::Test, O::Failing) => S::Broken,
        (S::Failing { since }, O::Failing) => S::Failing { since: *since },
        (_, O::Failing) => S::Failing { since: now },
    })
}

/// The projects a connection serves, when it serves only named projects
/// (no thread outside them, no line): an MCP server named for projects is
/// checked for it only when named for all of them. None when it serves
/// more broadly.
pub fn projects_of(reach: &Reach, rows: &Rows<'_>) -> Option<Vec<ProjectId>> {
    if reach.threads != ThreadReach::None || !reach.lines.is_empty() {
        return None;
    }
    let mut projects: Vec<ProjectId> = match &reach.projects {
        ProjectReach::All => return None,
        ProjectReach::None => Vec::new(),
        ProjectReach::Only { projects } => projects.clone(),
        ProjectReach::Compartments { compartments } => {
            rows.projects.iter().filter(|(_, compartment)| compartment.as_ref().is_some_and(|c| compartments.contains(c))).map(|(project, _)| project.clone()).collect()
        }
    };
    projects.retain(|project| !reach.except.contains(project));
    projects.sort();
    projects.dedup();
    Some(projects)
}

/// Where a connection is checked now.
pub fn pick(row: &Connection, rows: &Rows<'_>, connected: &[(NodeId, NodeNow)]) -> Pick {
    pick_for(row, rows, connected, CONNECTION_CHECK_FEATURE)
}

/// Where a connection runs now, on a node that says `feature`: as
/// [`pick`], for its checks (`connection_check`) or its reader
/// (`reader_run`).
pub fn pick_for(row: &Connection, rows: &Rows<'_>, connected: &[(NodeId, NodeNow)], feature: &str) -> Pick {
    let takes_checks = |now: &NodeNow| now.features.iter().any(|said| said == feature);
    match &row.reader.runs_on {
        RunsOn::Node { node } => {
            let Some(paired) = rows.nodes.iter().find(|known| &known.id == node) else {
                return Pick::Broken("the node it runs on is no longer paired".into());
            };
            if paired.revoked {
                return Pick::Broken("node is revoked".into());
            }
            // A cloud thread sandbox is no machine of its own: what runs
            // there (and a credential sent with it) never goes to one.
            if paired.sandbox.is_some() || connected.iter().any(|(id, now)| id == node && now.sandbox.is_some()) {
                return Pick::Broken("the node it runs on is a cloud thread sandbox, which runs no connection".into());
            }
            match serving(node, &row.reach, rows) {
                Serving::No => return Pick::Broken("node does not serve this connection's reach".into()),
                Serving::Off => return Pick::Wait,
                Serving::Yes => {}
            }
            if !paired.state.takes_work() {
                return Pick::Wait;
            }
            match connected.iter().find(|(id, _)| id == node) {
                Some((_, now)) if takes_checks(now) => Pick::Node(node.clone()),
                _ => Pick::Wait,
            }
        }
        RunsOn::Kind { kind } => {
            // A node that serves the whole reach first, then one that
            // serves some of it; of each, the lowest id.
            let mut fit: Vec<(bool, &NodeId)> = connected
                .iter()
                .filter(|(_, now)| takes_checks(now))
                // A cloud thread sandbox is no machine of its own: never one.
                .filter(|(_, now)| now.sandbox.is_none())
                .filter_map(|(id, now)| {
                    rows.nodes
                        .iter()
                        .find(|known| &known.id == id)
                        // Nor an Agent-Managed server: it runs a connection
                        // only where one names it.
                        .filter(|known| known.is_machine() && known.state.takes_work())
                        .map(|known| (id, now, known))
                })
                .filter(|(_, now, known)| of_kind(kind, known, now))
                .filter(|(id, _, _)| serving(id, &row.reach, rows) == Serving::Yes)
                .map(|(id, _, _)| (!whole(id, &row.reach, rows), id))
                .collect();
            fit.sort();
            fit.first().map_or(Pick::Wait, |(_, id)| Pick::Node((*id).clone()))
        }
    }
}

/// Whether a node is of a kind: `any`, its system (`macos`, `linux`), its
/// CPU, or its name.
pub(crate) fn of_kind(kind: &str, node: &Node, now: &NodeNow) -> bool {
    let kind = kind.trim().to_lowercase();
    if kind.is_empty() || kind == "any" {
        return true;
    }
    let os = node.os.to_lowercase();
    let mac = ["mac", "macos", "darwin", "osx"].contains(&kind.as_str()) && (os.contains("mac") || os.contains("darwin"));
    mac || (!os.is_empty() && os.split(|c: char| !c.is_alphanumeric()).any(|word| word == kind))
        || now.arch.as_deref().is_some_and(|arch| arch.eq_ignore_ascii_case(&kind))
        || node.name.trim().eq_ignore_ascii_case(&kind)
}

/// Whether a node serves a connection's reach (R4, `targets::node_reach`):
/// one with no place serves everything not sealed off; one with places
/// serves what one of them reaches ([`serves`]), and only while that place
/// is on.
pub(crate) fn serving(node: &NodeId, reach: &Reach, rows: &Rows<'_>) -> Serving {
    // An Agent-Managed server serves no work but its own project's threads
    // that name it: no connection, routine or check is sent there.
    if agent_managed(node, rows) {
        return Serving::No;
    }
    let placed: Vec<&Place> = rows.places.iter().filter(|place| place.node.as_ref() == Some(node)).collect();
    if placed.is_empty() {
        return if serves(&Reach::everywhere(), reach, rows) { Serving::Yes } else { Serving::No };
    }
    let covering: Vec<&&Place> = placed.iter().filter(|place| serves(&place.reach, reach, rows)).collect();
    if covering.is_empty() {
        Serving::No
    } else if covering.iter().any(|place| place.state == PlaceState::On) {
        Serving::Yes
    } else {
        Serving::Off
    }
}

/// Whether a node serves all of a reach (as [`covers`] asks), at one place
/// that is on, or with no place. Per place, as [`serving`] and [`serves`]
/// ask too: a node whose places cover the reach only together (a project
/// at each) is not whole, and ranks with those that serve some of it. That
/// only orders the nodes that serve it: with no whole node, it is still
/// picked, by its id.
fn whole(node: &NodeId, reach: &Reach, rows: &Rows<'_>) -> bool {
    if agent_managed(node, rows) {
        return false;
    }
    let mut placed = rows.places.iter().filter(|place| place.node.as_ref() == Some(node)).peekable();
    if placed.peek().is_none() {
        return covers(&Reach::everywhere(), reach, rows);
    }
    placed.any(|place| place.state == PlaceState::On && covers(&place.reach, reach, rows))
}

/// The projects a check sent to `node` names ([`projects_of`]), narrowed to
/// those the node serves (at a place that is on, or, with no place, those
/// not sealed off): an MCP server named for the projects one machine
/// serves is checked there for them. A sealed project is never left out:
/// a node is picked only when it serves all of them ([`serves`]), and one
/// left out would let a server named for the rest answer for it.
pub fn order_projects(reach: &Reach, node: &NodeId, rows: &Rows<'_>) -> Option<Vec<ProjectId>> {
    let projects = projects_of(reach, rows)?;
    if agent_managed(node, rows) {
        return Some(Vec::new());
    }
    let placed: Vec<&Place> = rows.places.iter().filter(|place| place.node.as_ref() == Some(node)).collect();
    let served = |project: &ProjectId| {
        let ctx = project_ctx(project, rows);
        if ctx.sealed {
            return true;
        }
        if placed.is_empty() {
            return Reach::everywhere().covers(&ctx);
        }
        placed.iter().any(|place| place.state == PlaceState::On && place.reach.covers(&ctx))
    };
    Some(projects.into_iter().filter(|project| served(project)).collect())
}

/// Whether a node is an Agent-Managed server (`Node::agent_managed`).
fn agent_managed(node: &NodeId, rows: &Rows<'_>) -> bool {
    rows.nodes.iter().any(|row| &row.id == node && row.agent_managed.is_some())
}

fn sealed(compartment: &CompartmentId, rows: &Rows<'_>) -> bool {
    rows.compartments.iter().any(|c| &c.id == compartment && c.sealed)
}

/// A project's work, as a reach is asked about it.
fn project_ctx(project: &ProjectId, rows: &Rows<'_>) -> ReachCtx {
    let compartment = rows.projects.iter().find(|(id, _)| id == project).and_then(|(_, compartment)| compartment.clone());
    ReachCtx { project: Some(project.clone()), sealed: compartment.as_ref().is_some_and(|c| sealed(c, rows)), compartment, root: None, line: None }
}

/// Whether a reach serves sealed work alone (or nothing): it names only
/// sealed projects or compartments, and no thread outside them or line.
fn sealed_only(reach: &Reach, rows: &Rows<'_>) -> bool {
    if reach.threads != ThreadReach::None || !reach.lines.is_empty() {
        return false;
    }
    match &reach.projects {
        ProjectReach::None => true,
        ProjectReach::All => false,
        ProjectReach::Only { projects } => projects.iter().all(|project| project_ctx(project, rows).sealed),
        ProjectReach::Compartments { compartments } => compartments.iter().all(|c| sealed(c, rows)),
    }
}

/// Whether `wide` reaches all the work `narrow` does: each project, each
/// compartment (and the projects to come in it), the threads outside
/// projects, each named root thread and each line. A reach that serves
/// sealed work alone never covers one that names none of it (nor one that
/// reaches nothing).
pub fn covers(wide: &Reach, narrow: &Reach, rows: &Rows<'_>) -> bool {
    let mut any = false;
    let mut ok = true;
    match &narrow.projects {
        ProjectReach::None => {}
        ProjectReach::All => {
            any = true;
            ok &= wide.projects == ProjectReach::All && wide.except.iter().all(|project| narrow.except.contains(project));
        }
        ProjectReach::Only { projects } => {
            for project in projects.iter().filter(|project| !narrow.except.contains(project)) {
                any = true;
                ok &= wide.covers(&project_ctx(project, rows));
            }
        }
        ProjectReach::Compartments { compartments } => {
            for compartment in compartments {
                any = true;
                // The projects to come in it, then those in it now.
                let later = match &wide.projects {
                    ProjectReach::Compartments { compartments: wider } => wider.contains(compartment),
                    ProjectReach::All => !sealed(compartment, rows),
                    _ => false,
                };
                ok &= later
                    && wide.except.iter().all(|project| narrow.except.contains(project) || project_ctx(project, rows).compartment.as_ref() != Some(compartment));
                for (project, _) in rows.projects.iter().filter(|(id, c)| c.as_ref() == Some(compartment) && !narrow.except.contains(id)) {
                    ok &= wide.covers(&project_ctx(project, rows));
                }
            }
        }
    }
    match &narrow.threads {
        ThreadReach::None => {}
        ThreadReach::AllOutside => {
            any = true;
            ok &= wide.covers(&ReachCtx::default());
        }
        ThreadReach::Only { threads } => {
            for root in threads {
                any = true;
                ok &= match rows.threads.iter().find(|(thread, _)| thread == root) {
                    Some((_, project)) => {
                        let ctx = match project {
                            Some(project) => project_ctx(project, rows),
                            None => ReachCtx::default(),
                        };
                        wide.covers(&ReachCtx { root: Some(root.clone()), ..ctx })
                    }
                    // A thread not known: only a reach that names it.
                    None => matches!(&wide.threads, ThreadReach::Only { threads: wider } if wider.contains(root)),
                };
            }
        }
    }
    for line in &narrow.lines {
        any = true;
        ok &= wide.covers(&ReachCtx { line: Some(line.clone()), ..ReachCtx::default() });
    }
    if !any {
        return !sealed_only(wide, rows);
    }
    ok
}

/// Whether a place's reach serves a connection's, to check it there: all of
/// the connection's sealed work (each sealed project, compartment and
/// thread in one, as [`covers`] asks), and some of its work that is not
/// sealed. So a connection for everywhere is checked on a machine that
/// serves only some projects, or every project but one, or no thread
/// outside projects: what is checked is the tool on that machine. A place
/// that serves sealed work alone serves only a connection it covers whole;
/// a connection that reaches nothing is served by any other place.
pub fn serves(wide: &Reach, narrow: &Reach, rows: &Rows<'_>) -> bool {
    if sealed_only(wide, rows) {
        return covers(wide, narrow, rows);
    }
    // Some work at all; all the sealed work reached; some unsealed work,
    // and some of it reached.
    let (mut any, mut sealed_ok, mut open, mut shared) = (false, true, false, false);
    match &narrow.projects {
        ProjectReach::None => {}
        ProjectReach::All => {
            any = true;
            open = true;
            // The projects to come (never sealed), then those there now.
            shared |= match &wide.projects {
                ProjectReach::All => true,
                ProjectReach::Compartments { compartments } => compartments.iter().any(|c| !sealed(c, rows)),
                _ => false,
            };
            for (project, _) in rows.projects.iter().filter(|(id, _)| !narrow.except.contains(id)) {
                let ctx = project_ctx(project, rows);
                shared |= !ctx.sealed && wide.covers(&ctx);
            }
        }
        ProjectReach::Only { projects } => {
            for project in projects.iter().filter(|project| !narrow.except.contains(project)) {
                any = true;
                let ctx = project_ctx(project, rows);
                if ctx.sealed {
                    sealed_ok &= wide.covers(&ctx);
                } else {
                    open = true;
                    shared |= wide.covers(&ctx);
                }
            }
        }
        ProjectReach::Compartments { compartments } => {
            for compartment in compartments {
                any = true;
                let later = match &wide.projects {
                    ProjectReach::Compartments { compartments: wider } => wider.contains(compartment),
                    ProjectReach::All => !sealed(compartment, rows),
                    _ => false,
                };
                let now: Vec<&ProjectId> = rows.projects.iter().filter(|(id, c)| c.as_ref() == Some(compartment) && !narrow.except.contains(id)).map(|(id, _)| id).collect();
                if sealed(compartment, rows) {
                    sealed_ok &= later
                        && wide.except.iter().all(|project| narrow.except.contains(project) || project_ctx(project, rows).compartment.as_ref() != Some(compartment));
                    sealed_ok &= now.iter().all(|project| wide.covers(&project_ctx(project, rows)));
                } else {
                    open = true;
                    shared |= later || now.iter().any(|project| wide.covers(&project_ctx(project, rows)));
                }
            }
        }
    }
    match &narrow.threads {
        ThreadReach::None => {}
        ThreadReach::AllOutside => {
            any = true;
            open = true;
            shared |= wide.covers(&ReachCtx::default());
        }
        ThreadReach::Only { threads } => {
            for root in threads {
                any = true;
                match rows.threads.iter().find(|(thread, _)| thread == root) {
                    Some((_, project)) => {
                        let ctx = match project {
                            Some(project) => project_ctx(project, rows),
                            None => ReachCtx::default(),
                        };
                        let in_sealed = ctx.sealed;
                        let reached = wide.covers(&ReachCtx { root: Some(root.clone()), ..ctx });
                        if in_sealed {
                            sealed_ok &= reached;
                        } else {
                            open = true;
                            shared |= reached;
                        }
                    }
                    // A thread not known: as strictly as sealed work, only a
                    // reach that names it.
                    None => sealed_ok &= matches!(&wide.threads, ThreadReach::Only { threads: wider } if wider.contains(root)),
                }
            }
        }
    }
    for line in &narrow.lines {
        any = true;
        open = true;
        shared |= wide.covers(&ReachCtx { line: Some(line.clone()), ..ReachCtx::default() });
    }
    // Nothing: served by a place that serves some unsealed work, as this
    // one does (it serves more than sealed work).
    if !any {
        return true;
    }
    sealed_ok && (!open || shared)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::{NodeState, Reader, ReaderVersion};
    use serde_json::json;

    fn id<T: std::str::FromStr>(text: &str) -> T
    where
        T::Err: std::fmt::Debug,
    {
        text.parse().unwrap_or_else(|err| panic!("{text}: {err:?}"))
    }

    fn node(id_: &str, os: &str, revoked: bool) -> Node {
        serde_json::from_value(json!({ "id": id_, "name": format!("machine {}", &id_[id_.len() - 2..]), "public_key": "k", "os": os, "revoked": revoked, "rev": 1, "created_rev": 1 })).unwrap()
    }

    fn now(features: &[&str]) -> NodeNow {
        NodeNow { connected: true, features: features.iter().map(|f| (*f).to_owned()).collect(), ..NodeNow::default() }
    }

    fn connection(runs_on: RunsOn, reach: Reach) -> Connection {
        Connection {
            id: id("con_01ARZ3NDEKTSV4RRFFQ69G5FAV"),
            name: "Sample".into(),
            reader: Reader { versions: vec![ReaderVersion { number: 1, blob: "cli:tool".into(), by: Actor::Hub, at: 1 }], runs_on },
            backend: ConnectionBackend::Cli { program: "tool".into(), health_cmd: Vec::new(), skill: None },
            summary: None,
            use_when: None,
            last_checked: None,
            last_reason: None,
            declares: Default::default(),
            credential: None,
            made_by: None,
            state: ConnectionState::Test,
            reach,
            kind: None,
            rev: Revision::ZERO,
            created_rev: Revision::ZERO,
        }
    }

    fn place(node: &str, reach: Reach, on: bool) -> Place {
        let mut place: Place = serde_json::from_value(json!({
            "id": format!("plc_01ARZ3NDEKTSV4RRFFQ69G5F{}", &node[node.len() - 2..]),
            "name": "p", "where": "here", "at_once": 1, "when_full": { "then": "queue" }, "state": if on { "on" } else { "off" }, "rev": 1, "created_rev": 1
        }))
        .unwrap_or_else(|err| panic!("a place: {err}"));
        place.node = Some(id(node));
        place.reach = reach;
        place
    }

    fn project(id_: &str, compartment: Option<&str>) -> (ProjectId, Option<CompartmentId>) {
        (id(id_), compartment.map(id))
    }

    fn compartment(id_: &str, sealed: bool) -> Compartment {
        Compartment { id: id(id_), name: "c".into(), sealed, rev: Revision::ZERO, created_rev: Revision::ZERO }
    }

    fn only(projects: &[&ProjectId]) -> Reach {
        Reach { projects: ProjectReach::Only { projects: projects.iter().map(|p| (*p).clone()).collect() }, threads: ThreadReach::None, lines: Vec::new(), except: Vec::new() }
    }

    fn in_compartments(compartments: &[&str]) -> Reach {
        Reach { projects: ProjectReach::Compartments { compartments: compartments.iter().map(|c| id(c)).collect() }, threads: ThreadReach::None, lines: Vec::new(), except: Vec::new() }
    }

    fn lines(lines: &[&str]) -> Reach {
        Reach { projects: ProjectReach::None, threads: ThreadReach::None, lines: lines.iter().map(|l| (*l).to_owned()).collect(), except: Vec::new() }
    }

    const A: &str = "nod_01ARZ3NDEKTSV4RRFFQ69G5FA1";
    const B: &str = "nod_01ARZ3NDEKTSV4RRFFQ69G5FA2";
    const C: &str = "nod_01ARZ3NDEKTSV4RRFFQ69G5FA3";
    const SEALED: &str = "cmp_01ARZ3NDEKTSV4RRFFQ69G5FA1";
    const OPEN: &str = "cmp_01ARZ3NDEKTSV4RRFFQ69G5FA2";
    const P_SEALED: &str = "prj_01ARZ3NDEKTSV4RRFFQ69G5FA1";
    const P_OPEN: &str = "prj_01ARZ3NDEKTSV4RRFFQ69G5FA2";
    const P_LOOSE: &str = "prj_01ARZ3NDEKTSV4RRFFQ69G5FA3";

    fn capable(ids: &[&str]) -> Vec<(NodeId, NodeNow)> {
        ids.iter().map(|node| (id::<NodeId>(node), now(&[CONNECTION_CHECK_FEATURE]))).collect()
    }

    #[test]
    fn a_check_is_fitted_to_the_state_the_record_takes() {
        use ConnectionCheckOutcome as O;
        use ConnectionState as S;
        assert_eq!(fitted(&S::Test, O::Ok, 9), Some(S::Ok));
        assert_eq!(fitted(&S::Test, O::SignIn, 9), Some(S::SignIn));
        assert_eq!(fitted(&S::Test, O::Broken, 9), Some(S::Broken));
        assert_eq!(fitted(&S::Test, O::Failing, 9), Some(S::Broken), "a test ends ok, sign_in or broken");
        assert_eq!(fitted(&S::Ok, O::Failing, 9), Some(S::Failing { since: 9 }));
        assert_eq!(fitted(&S::SignIn, O::Failing, 9), Some(S::Failing { since: 9 }));
        assert_eq!(fitted(&S::Failing { since: 3 }, O::Failing, 9), Some(S::Failing { since: 3 }), "since the first failing check");
        assert_eq!(fitted(&S::Failing { since: 3 }, O::Ok, 9), Some(S::Ok));
        assert_eq!(fitted(&S::Ok, O::Broken, 9), Some(S::Broken));
        assert_eq!(fitted(&S::Broken, O::Ok, 9), None);
        assert_eq!(fitted(&S::Test, O::Unknown, 9), None, "an outcome from a newer node keeps nothing");
    }

    #[test]
    fn a_node_is_picked_that_takes_checks_is_of_the_kind_and_takes_work() {
        let mut nodes = vec![node(A, "macOS 27", false), node(B, "Ubuntu 24.04 (linux)", false), node(C, "macOS 26", true)];
        let rows = Rows { nodes: &nodes, ..Rows::default() };
        let all = capable(&[B, A, C]);
        let kind = |kind: &str| connection(RunsOn::Kind { kind: kind.into() }, Reach::everywhere());
        assert_eq!(pick(&kind("any"), &rows, &all), Pick::Node(id(A)), "the lowest id");
        assert_eq!(pick(&kind("linux"), &rows, &all), Pick::Node(id(B)));
        assert_eq!(pick(&kind("MacOS"), &rows, &all), Pick::Node(id(A)), "never a revoked one");
        assert_eq!(pick(&kind("windows"), &rows, &all), Pick::Wait);
        // One from before checks is never asked.
        let old = vec![(id::<NodeId>(A), now(&[])), (id::<NodeId>(B), now(&[CONNECTION_CHECK_FEATURE]))];
        assert_eq!(pick(&kind("any"), &rows, &old), Pick::Node(id(B)));
        assert_eq!(pick(&kind("macos"), &rows, &old), Pick::Wait);
        // A cloud thread sandbox is never picked by kind.
        let sandboxed = vec![(id::<NodeId>(A), NodeNow { sandbox: Some("a-provider".into()), ..now(&[CONNECTION_CHECK_FEATURE]) })];
        assert_eq!(pick(&kind("any"), &rows, &sandboxed), Pick::Wait);

        let on = |node: &str| connection(RunsOn::Node { node: id(node) }, Reach::everywhere());
        assert_eq!(pick(&on(A), &rows, &all), Pick::Node(id(A)));
        // Pinned to a cloud thread sandbox, nothing (nor its credential)
        // is ever sent there: as it is connected now, or as it was paired.
        let broken = Pick::Broken("the node it runs on is a cloud thread sandbox, which runs no connection".into());
        assert_eq!(pick_for(&on(A), &rows, &sandboxed, CONNECTION_CHECK_FEATURE), broken);
        let mut paired_in_sandbox = nodes.clone();
        paired_in_sandbox[0].sandbox = Some(id("sbx_01ARZ3NDEKTSV4RRFFQ69G5FAV"));
        let in_sandbox = Rows { nodes: &paired_in_sandbox, ..Rows::default() };
        assert_eq!(pick_for(&on(A), &in_sandbox, &all, CONNECTION_CHECK_FEATURE), broken);
        assert_eq!(pick_for(&on(A), &in_sandbox, &[], CONNECTION_CHECK_FEATURE), broken, "even while it is away");
        assert_eq!(pick(&on(A), &rows, &old), Pick::Wait, "a node from before is not marked broken");
        assert_eq!(pick(&on(A), &rows, &[]), Pick::Wait, "an absent node is waited for");
        assert_eq!(pick(&on(C), &rows, &all), Pick::Broken("node is revoked".into()));
        assert_eq!(pick(&on("nod_01ARZ3NDEKTSV4RRFFQ69G5FA9"), &rows, &all), Pick::Broken("the node it runs on is no longer paired".into()));

        // A paused or off node waits, by kind or its own.
        nodes[0].state = NodeState::Paused;
        nodes[1].state = NodeState::Off;
        let rows = Rows { nodes: &nodes, ..Rows::default() };
        assert_eq!(pick(&on(A), &rows, &all), Pick::Wait);
        assert_eq!(pick(&on(B), &rows, &all), Pick::Wait);
        assert_eq!(pick(&kind("any"), &rows, &all), Pick::Wait);
    }

    #[test]
    fn a_node_with_no_place_never_serves_sealed_work() {
        let (p_sealed, p_open): (ProjectId, ProjectId) = (id(P_SEALED), id(P_OPEN));
        let nodes = vec![node(A, "linux", false), node(B, "linux", false)];
        let projects = vec![project(P_SEALED, Some(SEALED)), project(P_OPEN, Some(OPEN))];
        let compartments = vec![compartment(SEALED, true), compartment(OPEN, false)];
        // B is the sealed compartment's own machine; A has no place.
        let places = vec![place(B, in_compartments(&[SEALED]), true)];
        let rows = Rows { nodes: &nodes, places: &places, projects: &projects, compartments: &compartments, threads: &[] };
        let all = capable(&[A, B]);
        let sealed_work = connection(RunsOn::Kind { kind: "any".into() }, only(&[&p_sealed]));
        assert_eq!(pick(&sealed_work, &rows, &all), Pick::Node(id(B)), "never the unplaced node, though its id is lower");
        let pinned = |node: &str, reach: Reach| connection(RunsOn::Node { node: id(node) }, reach);
        assert_eq!(pick(&pinned(A, only(&[&p_sealed])), &rows, &all), Pick::Broken("node does not serve this connection's reach".into()));
        assert_eq!(pick(&pinned(B, only(&[&p_sealed])), &rows, &all), Pick::Node(id(B)));
        // The sealed machine never serves other work, nor lines, nor nothing.
        assert_eq!(pick(&pinned(B, only(&[&p_open])), &rows, &all), Pick::Broken("node does not serve this connection's reach".into()));
        assert_eq!(pick(&pinned(B, Reach::everywhere()), &rows, &all), Pick::Broken("node does not serve this connection's reach".into()));
        assert_eq!(pick(&pinned(B, lines(&["a-line"])), &rows, &all), Pick::Broken("node does not serve this connection's reach".into()));
        assert_eq!(pick(&pinned(B, Reach::nowhere()), &rows, &all), Pick::Broken("node does not serve this connection's reach".into()));
        // The unplaced one serves open work, lines and threads outside.
        assert_eq!(pick(&pinned(A, only(&[&p_open])), &rows, &all), Pick::Node(id(A)));
        assert_eq!(pick(&pinned(A, lines(&["a-line"])), &rows, &all), Pick::Node(id(A)));
        assert_eq!(pick(&pinned(A, in_compartments(&[SEALED])), &rows, &all), Pick::Broken("node does not serve this connection's reach".into()));
        let lines_only = connection(RunsOn::Kind { kind: "any".into() }, lines(&["a-line"]));
        assert_eq!(pick(&lines_only, &rows, &all), Pick::Node(id(A)));
    }

    #[test]
    fn a_place_that_is_off_waits_and_one_that_does_not_reach_never_checks() {
        let (p_open, p_loose): (ProjectId, ProjectId) = (id(P_OPEN), id(P_LOOSE));
        let nodes = vec![node(A, "linux", false), node(B, "linux", false)];
        let projects = vec![project(P_OPEN, Some(OPEN)), project(P_LOOSE, None)];
        let compartments = vec![compartment(OPEN, false)];
        let places = vec![place(A, only(&[&p_loose]), true), place(B, only(&[&p_open]), false)];
        let rows = Rows { nodes: &nodes, places: &places, projects: &projects, compartments: &compartments, threads: &[] };
        let all = capable(&[A, B]);
        let pinned = |node: &str, reach: Reach| connection(RunsOn::Node { node: id(node) }, reach);
        assert_eq!(pick(&pinned(B, only(&[&p_open])), &rows, &all), Pick::Wait, "its place is off: it waits");
        assert_eq!(pick(&pinned(A, only(&[&p_open])), &rows, &all), Pick::Broken("node does not serve this connection's reach".into()));
        let kind = connection(RunsOn::Kind { kind: "any".into() }, only(&[&p_open]));
        assert_eq!(pick(&kind, &rows, &all), Pick::Wait, "neither an off place nor one that does not reach");
        assert_eq!(pick(&connection(RunsOn::Kind { kind: "any".into() }, only(&[&p_loose])), &rows, &all), Pick::Node(id(A)));
    }

    #[test]
    fn a_reach_covers_another_only_when_it_reaches_all_its_work() {
        let (p_sealed, p_open, p_loose): (ProjectId, ProjectId, ProjectId) = (id(P_SEALED), id(P_OPEN), id(P_LOOSE));
        let projects = vec![project(P_SEALED, Some(SEALED)), project(P_OPEN, Some(OPEN)), project(P_LOOSE, None)];
        let compartments = vec![compartment(SEALED, true), compartment(OPEN, false)];
        let outside: (ThreadId, Option<ProjectId>) = (id("thr_01ARZ3NDEKTSV4RRFFQ69G5FA1"), None);
        let in_sealed: (ThreadId, Option<ProjectId>) = (id("thr_01ARZ3NDEKTSV4RRFFQ69G5FA2"), Some(p_sealed.clone()));
        let threads = vec![outside.clone(), in_sealed.clone()];
        let rows = Rows { nodes: &[], places: &[], projects: &projects, compartments: &compartments, threads: &threads };
        let everywhere = Reach::everywhere();
        assert!(covers(&everywhere, &everywhere, &rows));
        assert!(covers(&everywhere, &only(&[&p_open, &p_loose]), &rows));
        assert!(!covers(&everywhere, &only(&[&p_sealed]), &rows));
        assert!(!covers(&only(&[&p_open]), &everywhere, &rows));
        assert!(!covers(&only(&[&p_open]), &only(&[&p_open, &p_loose]), &rows));
        assert!(covers(&in_compartments(&[OPEN]), &only(&[&p_open]), &rows));
        assert!(covers(&everywhere, &in_compartments(&[OPEN]), &rows));
        assert!(!covers(&only(&[&p_open]), &in_compartments(&[OPEN]), &rows), "the projects to come in it");
        // Threads: outside projects, and named roots where they are.
        let roots = |threads: &[&(ThreadId, Option<ProjectId>)]| Reach { projects: ProjectReach::None, threads: ThreadReach::Only { threads: threads.iter().map(|t| t.0.clone()).collect() }, lines: Vec::new(), except: Vec::new() };
        assert!(covers(&everywhere, &roots(&[&outside]), &rows));
        assert!(!covers(&everywhere, &roots(&[&in_sealed]), &rows), "a root in a sealed project");
        assert!(covers(&in_compartments(&[SEALED]), &roots(&[&in_sealed]), &rows));
        let unknown = Reach { threads: ThreadReach::Only { threads: vec![id("thr_01ARZ3NDEKTSV4RRFFQ69G5FA9")] }, ..roots(&[]) };
        assert!(!covers(&everywhere, &unknown, &rows));
        assert!(covers(&unknown, &unknown, &rows));
        // Lines.
        assert!(covers(&everywhere, &lines(&["a-line"]), &rows), "nothing in a line is sealed");
        assert!(!covers(&only(&[&p_open]), &lines(&["a-line"]), &rows));
        assert!(covers(&lines(&["a-line", "b-line"]), &lines(&["a-line"]), &rows));
        // Nothing: covered by a reach that serves some unsealed work.
        assert!(covers(&everywhere, &Reach::nowhere(), &rows));
        assert!(!covers(&in_compartments(&[SEALED]), &Reach::nowhere(), &rows));
    }

    #[test]
    fn only_what_the_member_or_the_hub_wrote_runs_a_health_probe_and_readers_wait() {
        let member = Actor::Member { member: id("mem_01ARZ3NDEKTSV4RRFFQ69G5FAV") };
        let thread = Actor::Thread { thread: id("thr_01ARZ3NDEKTSV4RRFFQ69G5FAV") };
        let by = |actor: &Actor, backend: ConnectionBackend| {
            let mut row = connection(RunsOn::Kind { kind: "any".into() }, Reach::everywhere());
            row.reader.versions[0].by = actor.clone();
            row.backend = backend;
            row
        };
        let probe = || ConnectionBackend::Cli { program: "tool".into(), health_cmd: vec!["tool".into(), "status".into()], skill: None };
        let present = || ConnectionBackend::Cli { program: "tool".into(), health_cmd: Vec::new(), skill: None };
        let server = || ConnectionBackend::Mcp { server: "docs".into(), health_tool: None };
        assert!(!checkable(&by(&thread, probe())), "a thread's probe waits for the member");
        assert!(checkable(&by(&thread, present())));
        assert!(checkable(&by(&thread, server())));
        assert!(checkable(&by(&member, probe())));
        assert!(checkable(&by(&Actor::Hub, probe())));
        assert!(!checkable(&by(&member, ConnectionBackend::Reader)), "a reader is never checked here");
    }

    #[test]
    fn a_check_is_due_once_per_test_again_after_a_pause_and_on_the_slow_tick() {
        let mut row = connection(RunsOn::Kind { kind: "any".into() }, Reach::everywhere());
        let at = Instant::now();
        let mut seen = Seen::default();
        assert!(due(&seen, &row, 1, false, 0, at), "a test not sent yet");
        seen.tried.insert(row.id.clone(), (1, row.rev, at));
        assert!(!due(&seen, &row, 1, false, 0, at), "sent, at this version and revision");
        assert!(due(&seen, &row, 1, false, 0, at + RETRY), "its node did not answer: again after the pause");
        assert!(due(&seen, &row, 2, false, 0, at), "a new version");
        row.rev = Revision(7);
        assert!(due(&seen, &row, 1, false, 0, at), "a test asked for again");
        seen.going.insert(row.id.clone());
        assert!(!due(&seen, &row, 2, true, 0, at + RETRY), "never while one is under way");
        seen.going.clear();

        let minutes = |n: u64| (n * 60_000) as Millis;
        let now = minutes(100);
        row.state = ConnectionState::Ok;
        row.last_checked = Some(now - minutes(6));
        let later = at + RETRY;
        assert!(due(&seen, &row, 1, true, now, later), "the slow tick, stale and rested");
        assert!(!due(&seen, &row, 1, false, now, later), "only on the slow tick");
        assert!(!due(&seen, &row, 1, true, now, at), "not rested");
        row.last_checked = Some(now - minutes(2));
        assert!(!due(&seen, &row, 1, true, now, later), "checked lately");
        row.state = ConnectionState::Failing { since: 1 };
        row.last_checked = None;
        assert!(due(&seen, &row, 1, true, now, later));
        row.state = ConnectionState::Broken;
        assert!(!due(&seen, &row, 1, true, now, later), "never a broken one");
    }

    #[test]
    fn an_answer_stands_only_for_its_version_and_no_test_since() {
        let mut row = connection(RunsOn::Kind { kind: "any".into() }, Reach::everywhere());
        row.rev = Revision(5);
        assert!(answers(&row, 1, Revision(5)));
        assert!(!answers(&row, 0, Revision(5)), "an older version");
        assert!(!answers(&row, 1, Revision(3)), "a test was asked for since it was sent");
        row.state = ConnectionState::Ok;
        assert!(answers(&row, 1, Revision(3)), "a slow-tick check of a good one stands");
    }

    #[test]
    fn an_everywhere_connection_is_checked_where_some_of_its_unsealed_work_is() {
        let (p_open, p_loose): (ProjectId, ProjectId) = (id(P_OPEN), id(P_LOOSE));
        let nodes = vec![node(A, "linux", false), node(B, "linux", false)];
        let projects = vec![project(P_OPEN, Some(OPEN)), project(P_LOOSE, None)];
        let compartments = vec![compartment(OPEN, false)];
        // Projects split across two machines: neither serves all the work.
        let places = vec![place(A, only(&[&p_open]), true), place(B, only(&[&p_loose]), true)];
        let rows = Rows { nodes: &nodes, places: &places, projects: &projects, compartments: &compartments, threads: &[] };
        let all = capable(&[A, B]);
        let everywhere = || connection(RunsOn::Kind { kind: "any".into() }, Reach::everywhere());
        assert_eq!(pick(&everywhere(), &rows, &all), Pick::Node(id(A)), "by kind, the lowest id that serves some of it");
        assert_eq!(pick(&everywhere(), &rows, &capable(&[B])), Pick::Node(id(B)));
        let pinned = |node: &str, reach: Reach| connection(RunsOn::Node { node: id(node) }, reach);
        assert_eq!(pick(&pinned(A, Reach::everywhere()), &rows, &all), Pick::Node(id(A)));
        assert_eq!(pick(&pinned(B, Reach::everywhere()), &rows, &all), Pick::Node(id(B)));
        assert_eq!(pick(&pinned(A, only(&[&p_open, &p_loose])), &rows, &all), Pick::Node(id(A)), "some of the projects it names");
        // Work it does not share at all is still not served.
        assert_eq!(pick(&pinned(A, only(&[&p_loose])), &rows, &all), Pick::Broken("node does not serve this connection's reach".into()));
        assert_eq!(pick(&pinned(A, lines(&["a-line"])), &rows, &all), Pick::Broken("node does not serve this connection's reach".into()));

        // A place with an `except`, or with no thread outside projects.
        let excepting = vec![place(A, Reach { except: vec![p_loose.clone()], ..Reach::everywhere() }, true)];
        let rows = Rows { nodes: &nodes, places: &excepting, projects: &projects, compartments: &compartments, threads: &[] };
        assert_eq!(pick(&pinned(A, Reach::everywhere()), &rows, &all), Pick::Node(id(A)));
        let inside = vec![place(A, Reach { threads: ThreadReach::None, ..Reach::everywhere() }, true)];
        let rows = Rows { nodes: &nodes, places: &inside, projects: &projects, compartments: &compartments, threads: &[] };
        assert_eq!(pick(&pinned(A, Reach::everywhere()), &rows, &all), Pick::Node(id(A)));
        // Only threads outside projects, and lines: none of the projects.
        let outside = vec![place(A, Reach { projects: ProjectReach::None, ..Reach::everywhere() }, true)];
        let rows = Rows { nodes: &nodes, places: &outside, projects: &projects, compartments: &compartments, threads: &[] };
        assert_eq!(pick(&pinned(A, Reach::everywhere()), &rows, &all), Pick::Node(id(A)));
        assert_eq!(pick(&pinned(A, only(&[&p_open])), &rows, &all), Pick::Broken("node does not serve this connection's reach".into()));
    }

    #[test]
    fn sealed_work_needs_a_place_that_serves_all_of_it() {
        let (p_sealed, p_open, p_loose): (ProjectId, ProjectId, ProjectId) = (id(P_SEALED), id(P_OPEN), id(P_LOOSE));
        let projects = vec![project(P_SEALED, Some(SEALED)), project(P_OPEN, Some(OPEN)), project(P_LOOSE, None)];
        let compartments = vec![compartment(SEALED, true), compartment(OPEN, false)];
        let in_sealed: (ThreadId, Option<ProjectId>) = (id("thr_01ARZ3NDEKTSV4RRFFQ69G5FA2"), Some(p_sealed.clone()));
        let threads = vec![in_sealed.clone()];
        let rows = Rows { nodes: &[], places: &[], projects: &projects, compartments: &compartments, threads: &threads };
        let both = || only(&[&p_sealed, &p_open]);
        // Overlap on open work never stands in for sealed work.
        assert!(!serves(&only(&[&p_open]), &both(), &rows));
        assert!(!serves(&Reach::everywhere(), &both(), &rows));
        assert!(!serves(&Reach::everywhere(), &only(&[&p_sealed]), &rows));
        assert!(!serves(&Reach::everywhere(), &in_compartments(&[SEALED]), &rows));
        let roots = Reach { projects: ProjectReach::None, threads: ThreadReach::Only { threads: vec![in_sealed.0.clone()] }, lines: Vec::new(), except: Vec::new() };
        assert!(!serves(&Reach::everywhere(), &roots, &rows), "a root in a sealed project");
        // A place that reaches the sealed work, and some of the rest.
        let wide = Reach { projects: ProjectReach::Compartments { compartments: vec![id(SEALED), id(OPEN)] }, ..Reach::everywhere() };
        assert!(serves(&wide, &both(), &rows));
        assert!(serves(&wide, &Reach { projects: ProjectReach::Only { projects: vec![p_sealed.clone(), p_open.clone(), p_loose.clone()] }, ..Reach::nowhere() }, &rows));
        assert!(serves(&wide, &roots, &rows));
        // But not when it excepts a sealed project the connection reaches.
        let excepting = Reach { except: vec![p_sealed.clone()], ..wide.clone() };
        assert!(!serves(&excepting, &both(), &rows));
        assert!(!serves(&excepting, &in_compartments(&[SEALED]), &rows), "the sealed compartment's projects, now and to come");
        // A place for sealed work alone serves only what it covers whole.
        let sealed_place = in_compartments(&[SEALED]);
        assert!(serves(&sealed_place, &only(&[&p_sealed]), &rows));
        assert!(!serves(&sealed_place, &both(), &rows));
        assert!(!serves(&sealed_place, &Reach::everywhere(), &rows));
        assert!(!serves(&sealed_place, &lines(&["a-line"]), &rows));
        assert!(!serves(&sealed_place, &Reach::nowhere(), &rows));
        // A thread no one knows: only a place that names it.
        let unknown = Reach { threads: ThreadReach::Only { threads: vec![id("thr_01ARZ3NDEKTSV4RRFFQ69G5FA9")] }, ..Reach::nowhere() };
        assert!(!serves(&Reach::everywhere(), &unknown, &rows));
        assert!(serves(&unknown, &unknown, &rows));
        // Nothing, from any place that serves unsealed work.
        assert!(serves(&only(&[&p_open]), &Reach::nowhere(), &rows));

        // Pinned and by kind, on machines.
        let nodes = vec![node(A, "linux", false), node(B, "linux", false)];
        let places = vec![place(A, only(&[&p_open]), true), place(B, wide.clone(), true)];
        let rows = Rows { nodes: &nodes, places: &places, projects: &projects, compartments: &compartments, threads: &threads };
        let all = capable(&[A, B]);
        assert_eq!(pick(&connection(RunsOn::Kind { kind: "any".into() }, both()), &rows, &all), Pick::Node(id(B)), "never A, though its id is lower");
        assert_eq!(pick(&connection(RunsOn::Node { node: id(A) }, both()), &rows, &all), Pick::Broken("node does not serve this connection's reach".into()));
    }

    #[test]
    fn a_test_whose_first_check_fails_is_checked_once_more() {
        use ConnectionCheckOutcome as O;
        let mut row = connection(RunsOn::Kind { kind: "any".into() }, Reach::everywhere());
        row.rev = Revision(4);
        let at = Instant::now();
        let mut seen = Seen::default();
        seen.tried.insert(row.id.clone(), (1, row.rev, at));
        assert!(!due(&seen, &row, 1, false, 0, at));
        // The first failing check (a cold start that timed out) is let go,
        // and the test is due again at once.
        assert!(once_more(&mut seen, &row, 1, Revision(4), O::Failing));
        assert!(due(&seen, &row, 1, false, 0, at), "checked again at once, not after the pause");
        seen.tried.insert(row.id.clone(), (1, row.rev, at));
        // The second is kept: broken.
        assert!(!once_more(&mut seen, &row, 1, Revision(4), O::Failing));
        assert_eq!(fitted(&row.state, O::Failing, 9), Some(ConnectionState::Broken));
        // Once per version and revision: a test asked for again, or a new
        // version, gets its own second chance.
        assert!(once_more(&mut seen, &row, 1, Revision(6), O::Failing));
        assert!(once_more(&mut seen, &row, 2, Revision(4), O::Failing));
        // Only a failing check of a test: never ok, sign_in or broken, and
        // never a later check of a good one.
        let mut fresh = Seen::default();
        for outcome in [O::Ok, O::SignIn, O::Broken, O::Unknown] {
            assert!(!once_more(&mut fresh, &row, 1, Revision(4), outcome), "{outcome:?}");
        }
        row.state = ConnectionState::Ok;
        assert!(!once_more(&mut fresh, &row, 1, Revision(4), O::Failing));
        assert!(fresh.again.is_empty());
    }

    #[test]
    fn a_good_mcp_server_is_checked_less_often_than_a_cli() {
        let minutes = |n: u64| (n * 60_000) as Millis;
        let now = minutes(1000);
        let later = Instant::now() + RETRY;
        let seen = Seen::default();
        let mut server = connection(RunsOn::Kind { kind: "any".into() }, Reach::everywhere());
        server.backend = ConnectionBackend::Mcp { server: "docs".into(), health_tool: None };
        server.state = ConnectionState::Ok;
        server.last_checked = Some(now - minutes(10));
        assert_eq!(every(&seen, &server, now), MCP_CHECK_EVERY);
        assert!(!due(&seen, &server, 1, true, now, later), "not started again on every slow tick");
        server.last_checked = Some(now - minutes(31));
        assert!(due(&seen, &server, 1, true, now, later));
        // Failing or signed out: looked at as often as a CLI, to see it back.
        server.last_checked = Some(now - minutes(10));
        for state in [ConnectionState::Failing { since: 1 }, ConnectionState::SignIn] {
            server.state = state;
            assert_eq!(every(&seen, &server, now), CHECK_EVERY);
            assert!(due(&seen, &server, 1, true, now, later));
        }
        let mut cli = connection(RunsOn::Kind { kind: "any".into() }, Reach::everywhere());
        cli.state = ConnectionState::Ok;
        cli.last_checked = Some(now - minutes(10));
        assert_eq!(every(&seen, &cli, now), CHECK_EVERY);
        assert!(due(&seen, &cli, 1, true, now, later));
    }

    #[test]
    fn a_signed_out_mcp_server_is_checked_less_often_after_an_hour_and_starts_over_once_back() {
        let minutes = |n: u64| (n * 60_000) as Millis;
        let later = Instant::now() + RETRY;
        let mut seen = Seen::default();
        let mut server = connection(RunsOn::Kind { kind: "any".into() }, Reach::everywhere());
        server.backend = ConnectionBackend::Mcp { server: "docs".into(), health_tool: None };
        server.state = ConnectionState::SignIn;
        // Found signed out by the check at minute 1000.
        server.last_checked = Some(minutes(1000));
        let mut cli = connection(RunsOn::Kind { kind: "any".into() }, Reach::everywhere());
        cli.id = id("con_01ARZ3NDEKTSV4RRFFQ69G5FAW");
        cli.state = ConnectionState::SignIn;
        cli.last_checked = Some(minutes(1000));
        signed_out(&mut seen, &[server.clone(), cli.clone()], minutes(1001));
        assert_eq!(seen.signed_out.get(&server.id), Some(&minutes(1000)), "since the check that found it");
        assert!(!seen.signed_out.contains_key(&cli.id), "only an MCP server, which is started for each check");
        // The first hour: every five minutes, to see a sign-in soon.
        for at in [1005, 1030, 1059] {
            server.last_checked = Some(minutes(at - 5));
            assert_eq!(every(&seen, &server, minutes(at)), CHECK_EVERY, "minute {at}");
            assert!(due(&seen, &server, 1, true, minutes(at), later), "minute {at}");
        }
        // Then only every hour, however often the slow tick comes.
        let now = minutes(1060);
        signed_out(&mut seen, std::slice::from_ref(&server), now);
        assert_eq!(seen.signed_out.get(&server.id), Some(&minutes(1000)), "a later check does not start it over");
        assert_eq!(every(&seen, &server, now), SIGNED_OUT_CHECK_EVERY);
        server.last_checked = Some(now - minutes(5));
        assert!(!due(&seen, &server, 1, true, now, later));
        server.last_checked = Some(now - minutes(59));
        assert!(!due(&seen, &server, 1, true, now, later));
        server.last_checked = Some(now - minutes(60));
        assert!(due(&seen, &server, 1, true, now, later));
        // Only on the slow tick, as before.
        assert!(!due(&seen, &server, 1, false, now, later));
        // A CLI signed out as long: every five minutes still.
        cli.last_checked = Some(now - minutes(5));
        assert_eq!(every(&seen, &cli, now), CHECK_EVERY);
        // Signed in (or a test asked for, or gone): let go, so a later
        // sign-out waits an hour again.
        for back in [ConnectionState::Ok, ConnectionState::Test, ConnectionState::Failing { since: 1 }] {
            let mut moved = Seen::default();
            signed_out(&mut moved, std::slice::from_ref(&server), minutes(1000));
            server.state = back.clone();
            signed_out(&mut moved, std::slice::from_ref(&server), now);
            assert!(moved.signed_out.is_empty(), "{back:?}");
            server.state = ConnectionState::SignIn;
        }
        signed_out(&mut seen, &[], now);
        assert!(seen.signed_out.is_empty(), "gone");
        server.last_checked = Some(now - minutes(5));
        signed_out(&mut seen, std::slice::from_ref(&server), now);
        assert_eq!(every(&seen, &server, now), CHECK_EVERY, "signed out anew");
        // Never checked yet: since now. A check from the future (a clock
        // set back) counts from now.
        for checked in [None, Some(now + minutes(10))] {
            let mut fresh = Seen::default();
            server.last_checked = checked;
            signed_out(&mut fresh, std::slice::from_ref(&server), now);
            assert_eq!(fresh.signed_out.get(&server.id), Some(&now));
        }
    }

    #[test]
    fn a_node_is_whole_at_one_place_not_its_places_together() {
        let (p_open, p_loose): (ProjectId, ProjectId) = (id(P_OPEN), id(P_LOOSE));
        let nodes = vec![node(A, "linux", false), node(B, "linux", false)];
        let projects = vec![project(P_OPEN, Some(OPEN)), project(P_LOOSE, None)];
        let compartments = vec![compartment(OPEN, false)];
        let both = only(&[&p_open, &p_loose]);
        // A (lowest id) serves both projects, one at each of two places; B
        // serves both at one.
        let places = vec![place(A, only(&[&p_open]), true), place(A, only(&[&p_loose]), true), place(B, both.clone(), true)];
        let rows = Rows { nodes: &nodes, places: &places, projects: &projects, compartments: &compartments, threads: &[] };
        assert!(!whole(&id(A), &both, &rows), "per place");
        assert!(whole(&id(B), &both, &rows));
        let kind = connection(RunsOn::Kind { kind: "any".into() }, both.clone());
        assert_eq!(pick(&kind, &rows, &capable(&[A, B])), Pick::Node(id(B)));
        // With no whole node, A still serves some of it, and is picked; its
        // check names both projects, as each is served at a place of its.
        assert_eq!(pick(&kind, &rows, &capable(&[A])), Pick::Node(id(A)));
        assert_eq!(order_projects(&both, &id(A), &rows), Some(vec![p_open.clone(), p_loose.clone()]));
    }

    #[tokio::test]
    async fn checks_under_way_end_with_their_owner() {
        let wrote = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let under_way = Detached::default();
        let (started, has_started) = tokio::sync::oneshot::channel();
        let writes = wrote.clone();
        under_way.spawn(async move {
            let _ = started.send(());
            tokio::time::sleep(Duration::from_millis(300)).await;
            writes.store(true, Ordering::SeqCst);
        });
        has_started.await.unwrap();
        assert_eq!(under_way.len(), 1);
        // The hub demoted: its follow, and the checks with it, are dropped.
        drop(under_way);
        tokio::time::sleep(Duration::from_millis(600)).await;
        assert!(!wrote.load(Ordering::SeqCst), "nothing is written after");
        // Those that ended are let go.
        let under_way = Detached::default();
        under_way.spawn(async {});
        tokio::time::timeout(Duration::from_secs(5), async {
            while !under_way.is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("an ended check is let go");
    }

    #[test]
    fn by_kind_a_node_that_serves_the_whole_reach_wins_over_a_lower_one_that_overlaps() {
        let (p_open, p_loose): (ProjectId, ProjectId) = (id(P_OPEN), id(P_LOOSE));
        let nodes = vec![node(A, "linux", false), node(B, "linux", false), node(C, "linux", false)];
        let projects = vec![project(P_OPEN, Some(OPEN)), project(P_LOOSE, None)];
        let compartments = vec![compartment(OPEN, false)];
        // A (lowest id) serves one project; B serves everything.
        let places = vec![place(A, only(&[&p_open]), true), place(B, Reach::everywhere(), true)];
        let rows = Rows { nodes: &nodes, places: &places, projects: &projects, compartments: &compartments, threads: &[] };
        let kind = |reach: Reach| connection(RunsOn::Kind { kind: "any".into() }, reach);
        assert_eq!(pick(&kind(Reach::everywhere()), &rows, &capable(&[A, B])), Pick::Node(id(B)), "a check that worked on B stays there");
        assert_eq!(pick(&kind(only(&[&p_open, &p_loose])), &rows, &capable(&[A, B])), Pick::Node(id(B)));
        // Both serve all of it: the lowest id.
        assert_eq!(pick(&kind(only(&[&p_open])), &rows, &capable(&[A, B])), Pick::Node(id(A)));
        // With no node serving the whole reach, one that serves some of it.
        assert_eq!(pick(&kind(Reach::everywhere()), &rows, &capable(&[A])), Pick::Node(id(A)));
        // A node with no place serves the whole of an open reach.
        let unplaced = vec![place(A, only(&[&p_open]), true)];
        let rows = Rows { nodes: &nodes, places: &unplaced, projects: &projects, compartments: &compartments, threads: &[] };
        assert_eq!(pick(&kind(Reach::everywhere()), &rows, &capable(&[A, C])), Pick::Node(id(C)));
        // A place that is off does not make a whole one.
        let off = vec![place(A, only(&[&p_open]), true), place(B, Reach::everywhere(), false), place(B, only(&[&p_loose]), true)];
        let rows = Rows { nodes: &nodes, places: &off, projects: &projects, compartments: &compartments, threads: &[] };
        assert_eq!(pick(&kind(Reach::everywhere()), &rows, &capable(&[A, B])), Pick::Node(id(A)));
    }

    #[test]
    fn a_check_names_only_the_projects_its_node_serves_and_every_sealed_one() {
        let (p_sealed, p_open, p_loose): (ProjectId, ProjectId, ProjectId) = (id(P_SEALED), id(P_OPEN), id(P_LOOSE));
        let nodes = vec![node(A, "linux", false), node(B, "linux", false), node(C, "linux", false)];
        let projects = vec![project(P_SEALED, Some(SEALED)), project(P_OPEN, Some(OPEN)), project(P_LOOSE, None)];
        let compartments = vec![compartment(SEALED, true), compartment(OPEN, false)];
        // Projects split across machines, each with its own MCP server.
        let places = vec![
            place(A, only(&[&p_open]), true),
            place(B, only(&[&p_loose]), true),
            place(B, only(&[&p_open]), false),
            place(C, Reach { projects: ProjectReach::Compartments { compartments: vec![id(SEALED), id(OPEN)] }, ..Reach::nowhere() }, true),
        ];
        let rows = Rows { nodes: &nodes, places: &places, projects: &projects, compartments: &compartments, threads: &[] };
        let split = only(&[&p_open, &p_loose]);
        let picked = pick(&connection(RunsOn::Kind { kind: "any".into() }, split.clone()), &rows, &capable(&[A, B]));
        assert_eq!(picked, Pick::Node(id(A)));
        assert_eq!(order_projects(&split, &id(A), &rows), Some(vec![p_open.clone()]), "A's server for its own project answers");
        assert_eq!(order_projects(&split, &id(B), &rows), Some(vec![p_loose.clone()]), "never a project only an off place serves");
        // A node with no place: every project not sealed off.
        assert_eq!(order_projects(&split, &id("nod_01ARZ3NDEKTSV4RRFFQ69G5FA9"), &rows), Some(vec![p_open.clone(), p_loose.clone()]));
        // A sealed project is never left out.
        let with_sealed = only(&[&p_sealed, &p_open, &p_loose]);
        assert_eq!(order_projects(&with_sealed, &id(C), &rows), Some(vec![p_sealed.clone(), p_open.clone()]));
        assert_eq!(order_projects(&with_sealed, &id(A), &rows), Some(vec![p_sealed.clone(), p_open.clone()]));
        // A connection that serves more than projects names none, as before.
        assert_eq!(order_projects(&Reach::everywhere(), &id(A), &rows), None);
    }

    #[test]
    fn a_check_names_the_projects_its_connection_serves_alone() {
        let (p_sealed, p_open, p_loose): (ProjectId, ProjectId, ProjectId) = (id(P_SEALED), id(P_OPEN), id(P_LOOSE));
        let projects = vec![project(P_SEALED, Some(SEALED)), project(P_OPEN, Some(OPEN)), project(P_LOOSE, None)];
        let rows = Rows { projects: &projects, ..Rows::default() };
        assert_eq!(projects_of(&only(&[&p_open, &p_loose]), &rows), Some(vec![p_open.clone(), p_loose.clone()]));
        let excepting = Reach { except: vec![p_loose.clone()], ..only(&[&p_open, &p_loose]) };
        assert_eq!(projects_of(&excepting, &rows), Some(vec![p_open.clone()]));
        assert_eq!(projects_of(&in_compartments(&[SEALED, OPEN]), &rows), Some(vec![p_sealed, p_open.clone()]));
        assert_eq!(projects_of(&Reach::everywhere(), &rows), None);
        assert_eq!(projects_of(&Reach { lines: vec!["a-line".into()], ..only(&[&p_open]) }, &rows), None);
        assert_eq!(projects_of(&Reach { threads: ThreadReach::AllOutside, ..only(&[&p_open]) }, &rows), None);
    }
}
