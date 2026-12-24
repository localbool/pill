//! The way in for commands.
//!
//! One local socket. A caller sends one line of JSON and reads one line
//! back. Any command in the record's list can be sent on it as its caller,
//! the record can be read, a thread's pieces can be read, and the change
//! feed can be followed.
//!
//! Who a caller is: the socket's file is the hub's user's alone, and a
//! connection from any other user is closed. On top of that a caller shows
//! something only it holds. A member or an outside caller shows the hub's
//! local key, a file only the hub's user can read. A thread shows its
//! token, and so can speak only as itself.
//!
//! A thread's `command` and `read` here, by its token, are its tool calls,
//! made as its harness makes them (`Tools::run`): held to its tier, its
//! channels and the integrations it is offered, a sealed compartment's
//! read as an id that is not there. It names no rows to expect. So the
//! socket is never a way around what its tools let it do, for an agent
//! that finds its token (the key its harness is given for model requests)
//! and the socket's file, as a harness on the hub's own machine and user
//! could. A demo's seat shows the hub's local key, which speaks as the
//! member anyway: it is held to the record's rules, not to a tier.
//!
//! A query offered beside the commands (`pill_proto::reads`) is
//! `{"do":"read","as":…,"name":"board.read","args":{…}}`.
//!
//! A request:
//!
//! ```text
//! {"do":"command","as":{"kind":"member","member":"mem_…","key":"…"},
//!  "id":"…","name":"thread.send","args":{"thread":"thr_…","text":"…"}}
//! ```
//!
//! and its answer, `{"ok":true,"result":{…}}` or
//! `{"ok":false,"error":"…","rejected":{…}}`.

use std::net::SocketAddr;
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use pill_proto::command::Expect;
use pill_proto::{
    registry, Actor, AnyRow, Applied, Change, Command, Member, NodeId, Rejected, Revision, RowKind, RowRef,
    SyncCollection, ThreadId,
};
use pill_record::RecordStore;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
#[cfg(unix)]
use tokio::net::UnixListener;
use tokio::sync::{mpsc, oneshot};

use crate::way_in::WayIn;

use crate::clock::Clock;
use crate::keys::Keys;
use crate::nodes::Nodes;
use crate::outbox::Outbox;
use crate::record::Record;
use crate::runner::Msg;
use crate::tokens::Tokens;
use crate::transcripts::Transcripts;

/// How long changes are gathered before a follower is sent them.
const FOLLOW_EVERY: Duration = Duration::from_millis(100);
/// The most pieces one request for a thread's list returns.
const MOST_PIECES: usize = 10_000;

/// Who a caller says it is, and what it shows for it.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum As {
    Member { member: pill_proto::MemberId, key: String },
    Thread { token: String },
    Outside { name: String, key: String },
    /// A thread's seat, with the hub's local key: what a demo or a test
    /// seeds a board with. Only while `PILL_HUB_DEMO_SEATS=1`.
    Seat { thread: ThreadId, key: String },
    /// The hub's own seat, with the local key: what a demo or a test stages
    /// of the hub's own doing, and only the ask it raises for a payment
    /// provider's request (which no thread or member may raise), applied
    /// straight to the record ([`Socket::hub_seat_command`]). Only while
    /// `PILL_HUB_DEMO_SEATS=1`.
    HubSeat { key: String },
}

/// Whether the socket takes a thread's seat by its id and the local key.
fn seats_open() -> bool {
    std::env::var("PILL_HUB_DEMO_SEATS").is_ok_and(|v| v == "1")
}

pub(crate) struct Socket {
    pub clock: Arc<dyn Clock>,
    pub record: Record,
    pub transcripts: Transcripts,
    pub keys: Arc<Keys>,
    pub tokens: Arc<Tokens>,
    pub nodes: Nodes,
    pub outbox: Outbox,
    pub gateway: Option<Arc<crate::gateway::Kept>>,
    pub runner: mpsc::UnboundedSender<Msg>,
    pub node_address: SocketAddr,
    pub started: Instant,
    /// Where every command goes in.
    pub way: Arc<WayIn>,
    pub tools: Arc<crate::tools::Tools>,
    pub clients: Option<Arc<crate::clients::Clients>>,
    pub local: Option<Arc<crate::local::LocalNode>>,
    pub past: Arc<crate::past::Past>,
    /// What writes Memory's answers (`recall.ask`).
    pub decider: Arc<crate::decisions::Decider>,
    pub setup: Arc<crate::setup::Setup>,
    pub usage: Arc<crate::usage::Requests>,
    /// What the hub's start puts right on tasks of its own: `settle` waits
    /// for it, as [`crate::Hub::settle`] does.
    pub sweeps: crate::Sweeps,
    /// Routines' programs on nodes, settled with the rest.
    pub routines: Arc<crate::routines::Routines>,
}

/// All a thread asks of the hub's socket: its commands, the reads kept to
/// what it may see, the lists of commands, reads and settings, and its own
/// model requests. Everything else (the record whole, the live feed, a
/// transcript, the gateway, devices, nodes, status, the tools of another
/// thread) is a member's, refused before it is looked at.
pub(crate) const THREAD_VERBS: &[&str] = &["command", "read", "reads", "commands", "settings", "requests"];

/// Why a command with `expect` from anyone but a member is refused; the
/// record says the same in its `apply`. It names no row.
pub(crate) const EXPECT_REFUSED: &str = "`expect` is a member's: send the command without it";

/// Whether a thread may ask the socket for `verb`.
pub(crate) fn thread_may_ask(verb: &str) -> bool {
    THREAD_VERBS.contains(&verb)
}

fn thread_refused(verb: &str) -> Value {
    no(format!("`{verb}` is not a thread's: a thread reads with `read` (`record.rows` and its tools' other reads) and changes with `command`, each held to its tools"))
}

fn ok(result: impl serde::Serialize) -> Value {
    json!({ "ok": true, "result": result })
}

fn no(error: impl Into<String>) -> Value {
    json!({ "ok": false, "error": error.into() })
}

fn refused(rejected: &Rejected) -> Value {
    json!({ "ok": false, "error": rejected.to_string(), "rejected": rejected })
}

impl Socket {
    /// Listens on `path` and serves every connection until the task is
    /// dropped.
    #[cfg(unix)]
    pub(crate) fn listen(self, path: &Path) -> Result<tokio::task::JoinHandle<()>, String> {
        // A socket file left by a hub that is gone.
        if path.exists() {
            if std::os::unix::net::UnixStream::connect(path).is_ok() {
                return Err(format!("{}: a hub is already listening there", path.display()));
            }
            let _ = std::fs::remove_file(path);
        }
        let listener = UnixListener::bind(path).map_err(|err| format!("{}: {err}", path.display()))?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .map_err(|err| format!("{}: {err}", path.display()))?;
        // The hub's own user, as the file's owner.
        let owner = std::fs::metadata(path).map_err(|err| format!("{}: {err}", path.display()))?.uid();
        let socket = Arc::new(self);
        Ok(tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                };
                // Another user's process is not a local caller.
                if stream.peer_cred().map(|cred| cred.uid()).ok() != Some(owner) {
                    continue;
                }
                let socket = socket.clone();
                let (read, write) = stream.into_split();
                tokio::spawn(async move { socket.serve(read, write).await });
            }
        }))
    }

    /// Listens on Windows: a named pipe that only the hub's own user may
    /// open, from this machine alone, named in the file at `path`
    /// (`crate::win_os`), served until the task is dropped, which takes the
    /// file away. The pipe's DACL is what the peer's uid is on Unix.
    #[cfg(windows)]
    pub(crate) fn listen(self, path: &Path) -> Result<tokio::task::JoinHandle<()>, String> {
        let mut listener = crate::win_os::PipeListener::bind(path).map_err(|err| format!("{}: {err}", path.display()))?;
        let socket = Arc::new(self);
        Ok(tokio::spawn(async move {
            loop {
                let Ok(pipe) = listener.accept().await else {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                };
                let socket = socket.clone();
                let (read, write) = tokio::io::split(pipe);
                tokio::spawn(async move { socket.serve(read, write).await });
            }
        }))
    }

    async fn serve<R, W>(self: Arc<Self>, read: R, mut write: W)
    where
        R: AsyncRead + Unpin + Send + 'static,
        W: AsyncWrite + Unpin + Send + 'static,
    {
        let mut lines = BufReader::new(read).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if line.trim().is_empty() {
                continue;
            }
            let request: Value = match serde_json::from_str(&line) {
                Ok(request) => request,
                Err(err) => {
                    if send(&mut write, &no(format!("not JSON: {err}"))).await.is_err() {
                        return;
                    }
                    continue;
                }
            };
            let actor = match self.caller(request.get("as")).await {
                Ok(actor) => actor,
                Err(why) => {
                    if send(&mut write, &no(why)).await.is_err() {
                        return;
                    }
                    continue;
                }
            };
            // A thread asks only for what `THREAD_VERBS` names; the feed is
            // never its, so this comes before the connection becomes one.
            let verb = request["do"].as_str().unwrap_or("command");
            if matches!(actor, Actor::Thread { .. }) && !thread_may_ask(verb) {
                if send(&mut write, &thread_refused(verb)).await.is_err() {
                    return;
                }
                continue;
            }
            // The hub's demo seat never follows the feed: it raises one kind
            // of ask, or says what a profile's check found
            // (`hub_seat_command`), and nothing else.
            if matches!(actor, Actor::Hub) && verb != "command" {
                if send(&mut write, &no(format!("`{verb}` is not the hub seat's"))).await.is_err() {
                    return;
                }
                continue;
            }
            if verb == "follow" {
                // The connection is the feed's from here on.
                self.follow(&request, &mut lines, &mut write).await;
                return;
            }
            let answer = self.answer(actor, &request).await;
            if send(&mut write, &answer).await.is_err() {
                return;
            }
        }
    }

    /// Who is calling. Nothing is done for a caller that cannot show what
    /// only it holds.
    async fn caller(&self, shown: Option<&Value>) -> Result<Actor, String> {
        let Some(shown) = shown else {
            return Err("`as` is missing: who is calling, and its key or token".into());
        };
        let shown: As = serde_json::from_value(shown.clone()).map_err(|err| format!("`as`: {err}"))?;
        match shown {
            As::Member { member, key } => {
                if !self.keys.is_local_key(&key) {
                    return Err("that is not this hub's local key".into());
                }
                let id = member.clone();
                let row = self.record.read(move |store| store.find::<Member>(id.as_str())).await.map_err(|err| err.to_string())?;
                match row {
                    Some(row) if !row.revoked => Ok(Actor::Member { member }),
                    Some(_) => Err(format!("member {member} has been removed")),
                    None => Err(format!("member {member} does not exist")),
                }
            }
            As::Thread { token } => match self.tokens.caller(&token) {
                Some(thread) => Ok(Actor::Thread { thread }),
                None => Err("that token is no running thread's".into()),
            },
            As::Seat { thread, key } => {
                if !seats_open() {
                    return Err("a thread's seat is taken only while PILL_HUB_DEMO_SEATS=1".into());
                }
                if !self.keys.is_local_key(&key) {
                    return Err("that is not this hub's local key".into());
                }
                let id = thread.clone();
                match self.record.read(move |store| store.find::<pill_proto::Thread>(id.as_str())).await.map_err(|err| err.to_string())? {
                    Some(_) => Ok(Actor::Thread { thread }),
                    None => Err(format!("thread {thread} does not exist")),
                }
            }
            As::HubSeat { key } => {
                if !seats_open() {
                    return Err("the hub's seat is taken only while PILL_HUB_DEMO_SEATS=1".into());
                }
                if !self.keys.is_local_key(&key) {
                    return Err("that is not this hub's local key".into());
                }
                Ok(Actor::Hub)
            }
            As::Outside { name, key } => {
                if !self.keys.is_local_key(&key) {
                    return Err("that is not this hub's local key".into());
                }
                if name.trim().is_empty() {
                    return Err("an outside caller has a name".into());
                }
                Ok(Actor::Outside { name })
            }
        }
    }

    async fn answer(&self, actor: Actor, request: &Value) -> Value {
        let verb = request["do"].as_str().unwrap_or("command");
        // Checked again here for any other way in to `answer`.
        if matches!(actor, Actor::Thread { .. }) && !thread_may_ask(verb) {
            return thread_refused(verb);
        }
        // A thread's command or read by its token is its tool call, nothing
        // wider. A seat (`PILL_HUB_DEMO_SEATS=1`, shown with the hub's local
        // key, which lets its holder speak as the member anyway) seeds a
        // demo or a test as the thread on the record's rules alone, so a
        // demo can stage what only a harness does (a helper's helper); it
        // still names no rows to expect.
        if let (Actor::Thread { thread }, "command" | "read") = (&actor, verb) {
            if request["as"]["kind"] == "thread" {
                return Box::pin(self.as_tool(thread, verb == "read", request)).await;
            }
        }
        // The hub's demo seat: one command, and only straight to the record.
        if matches!(actor, Actor::Hub) {
            return match verb {
                "command" => match self.hub_seat_command(request).await {
                    Ok(applied) => ok(applied),
                    Err(rejected) => refused(&rejected),
                },
                _ => no(format!("`{verb}` is not the hub seat's: it raises a payment provider's ask or says what a profile's check found, and does nothing else")),
            };
        }
        match verb {
            "command" => match Box::pin(self.command(actor, request)).await {
                Ok(applied) => ok(applied),
                Err(rejected) => refused(&rejected),
            },
            "row" => {
                let Some(kind) = request["kind"].as_str().and_then(RowKind::parse) else {
                    return no("`kind` is not a kind of row");
                };
                let row = RowRef::new(kind, request["id"].as_str().unwrap_or_default());
                match self.record.read(move |store| store.row(&row)).await {
                    Ok(row) => ok(row.map(|row| self.current(row))),
                    Err(err) => no(err.to_string()),
                }
            }
            "rows" => {
                let Some(kind) = request["kind"].as_str().and_then(RowKind::parse) else {
                    return no("`kind` is not a kind of row");
                };
                match self.record.read(move |store| store.rows(kind)).await {
                    Ok(rows) => ok(rows.into_iter().map(|row| self.current(row)).collect::<Vec<_>>()),
                    Err(err) => no(err.to_string()),
                }
            }
            "changes" => {
                let rev = revision_of(request);
                let collections = collections_of(request);
                match self.changes(rev, collections, false).await {
                    Ok((rev, changes, _)) => ok(json!({ "rev": rev, "changes": changes })),
                    Err(err) => no(err),
                }
            }
            "events" => {
                let rev = revision_of(request);
                match self.record.read(move |store| store.events_since(rev)).await {
                    Ok(events) => ok(events),
                    Err(err) => no(err.to_string()),
                }
            }
            "queue" => match self.record.read(|store| store.queue_order()).await {
                Ok(queue) => ok(queue),
                Err(err) => no(err.to_string()),
            },
            "thread" => {
                let Some(thread) = request["thread"].as_str().and_then(|id| ThreadId::parse(id).ok()) else {
                    return no("`thread` is not a thread's id");
                };
                let row = RowRef::new(RowKind::Thread, thread.to_string());
                match self.record.read(move |store| store.row(&row)).await {
                    Ok(row) => ok(json!({
                        "row": row.map(|row| self.current(row)),
                        "hub": self.transcripts.view(&thread).unwrap_or_default(),
                        // Whether its token is good for model requests now
                        // (`Tokens::turn_open`: the record's turn, a turn run
                        // ahead of the queue, or work its node holds that asks
                        // the model while the thread is not held), and the
                        // answer on its way.
                        "token_good": self.tokens.turn_open(&thread),
                        "arriving": self.gateway.as_ref().and_then(|gateway| gateway.feed().arriving_for(&thread)),
                    })),
                    Err(err) => no(err.to_string()),
                }
            }
            // A look at a pill-router before it is connected (Settings →
            // Harnesses): the member's alone, never a thread's and no tool's.
            // At the address given (pill-router on this machine where none
            // is), with the key given, if any: never the key the hub keeps
            // (`pill-router:key`), which goes to the connected address alone.
            // What it found is said back, never the key.
            "pill_router_probe" => {
                if !matches!(actor, Actor::Member { .. }) {
                    return no("looking at a pill-router before it is connected is a member's to do");
                }
                let given = request["url"].as_str().map(str::trim).filter(|url| !url.is_empty()).unwrap_or(crate::pill_router::DEFAULT_URL);
                let url = match pill_proto::api::check_pill_router_url(given) {
                    Ok(url) => url,
                    Err(why) => return no(why),
                };
                let key = request["api_key"].as_str().map(str::trim).filter(|key| !key.is_empty());
                let mut probed = crate::pill_router::probe(&url, key).await;
                probed.status.checked_at = self.clock.now();
                ok(json!({ "url": url, "status": probed.status, "models": probed.models }))
            }
            // A secret is put under a name, or taken away. Its value goes
            // in and never comes out: an account's row names it, and the
            // gateway asks for it by that name.
            "secret" => {
                if !matches!(actor, Actor::Member { .. }) {
                    return no("a secret is a member's to set");
                }
                let Some(name) = request["name"].as_str().map(str::trim).filter(|name| !name.is_empty()) else {
                    return no("`name` is missing: the name the secret is kept under");
                };
                // The hub's own sign-in flows are kept under these names.
                if crate::oauth::reserved(name) {
                    return no(format!("names that begin `{}` are the hub's own: keep the secret under another name", crate::oauth::FLOW_PREFIX));
                }
                // pill-router's key is kept by its own commands alone, so
                // the hub takes each change up (and the record says whether
                // there is one): never put or dropped here.
                if crate::way_in::pill_router_reserved(name) {
                    return no("names that begin `pill-router:` are pill-router's key: paste or clear it in Settings → Harnesses → pill-router");
                }
                // A hosted MCP server's sign-in is the hub's to keep, renew
                // and forget: never put or dropped by name.
                if crate::remote_mcp::reserved(name) {
                    return no(format!("names that begin `{}` are hosted MCP servers' sign-ins, kept by the hub: sign in or out in Settings → Integrations", crate::remote_mcp::TOKEN_PREFIX));
                }
                // One the Vault password locks is let go, or written over,
                // only from Settings where the owner unlocked it.
                if self.keys.vault_sealed(name) {
                    return no(format!("`{name}` is locked by the Vault password: change it in Settings \u{2192} Vault"));
                }
                if request["drop"].as_bool() == Some(true) {
                    return match self.keys.drop_secret(name) {
                        Ok(was) => ok(json!({ "name": name, "dropped": was })),
                        Err(err) => no(err),
                    };
                }
                let Some(value) = request["value"].as_str().filter(|value| !value.is_empty()) else {
                    return no("`value` is missing: the secret itself");
                };
                // As one kept in the vault: with a Vault password on, locked
                // with the rest unless it is the hub's own.
                let infra = match crate::reads::secret_infra_while_locked(&self.record, &self.keys).await {
                    Ok(infra) => infra,
                    Err(err) => return no(err),
                };
                match self.keys.put_typed_secret_as(name, value, self.clock.now(), None, &crate::keys::Typed::default(), false, infra.as_ref()).map(Option::unwrap_or_default) {
                    Ok(version) => ok(json!({ "name": name, "version": version })),
                    Err(err) => no(err),
                }
            }
            // What setup reads of a node's machine: the harnesses it
            // has, each one's own folder of sessions, how an install goes.
            // The cutover of a move: this hub is demoted and its folder
            // copied, with a manifest of sums, to `to`.
            "snapshot" => {
                if !matches!(actor, Actor::Member { .. }) {
                    return no("moving the hub is a member's to do");
                }
                let Some(to) = request["to"].as_str().filter(|t| !t.trim().is_empty()) else {
                    return no("name the folder to copy the hub into: `to`");
                };
                let places = &self.way.places;
                let drain = std::time::Duration::from_millis(places.config.move_drain_ms);
                let debounce = self.way.book.get().map(|book| book.engine());
                match crate::mobility::export(&self.record, &places.keys, debounce.as_deref(), &places.config.data, std::path::Path::new(to), &actor, drain).await {
                    Ok(done) => {
                        // Demoted: nothing more is let in or run here.
                        places.demote();
                        ok(done)
                    }
                    // Demoted, though the copy was not put in place (TEAR-W8-FU1
                    // P1-1): this hub is the hub no longer all the same, so its
                    // relay, nodes, channels and sweeps stop as on a success.
                    Err(why) => {
                        if self.record.is_demoted() {
                            places.demote();
                        }
                        no(why)
                    }
                }
            }
            // The node's last answer unless `fresh`, or there is none.
            "found" => {
                if !matches!(actor, Actor::Member { .. }) {
                    return no("what a machine has is a member's to ask");
                }
                let Some(Ok(node)) = request["node"].as_str().map(NodeId::parse) else {
                    return no("name the node: `node`");
                };
                // The folders to look in for repositories: those the member
                // names now (first run), else those the projects send.
                let named: Option<Vec<String>> = request["folders"].as_array().map(|folders| folders.iter().filter_map(|f| f.as_str().map(str::to_owned)).collect());
                let fresh = request["fresh"].as_bool() == Some(true) || named.is_some();
                let folders = match named {
                    Some(folders) => folders,
                    None => self
                        .record
                        .read({
                            // Those on this machine, or on any: never one bound to another.
                            let on = node.clone();
                            move |store| Ok(store.all::<pill_proto::Project>()?.into_iter().flat_map(|p| p.settings.sent.folders).filter(|f| f.read_on(&on)).map(|f| f.path).collect::<Vec<String>>())
                        })
                        .await
                        .unwrap_or_default(),
                };
                let kept = if fresh { None } else { self.setup.last(&node) };
                let found = match kept {
                    Some(found) => found,
                    None => match self.setup.look(&self.outbox, &node, folders).await {
                        Ok(found) => found,
                        Err(err) => return no(err),
                    },
                };
                ok(self.setup.answer_known(&self.record, &node, found).await)
            }
            // Past sessions nodes have found: by words in their title or
            // first message, newest first.
            "sessions" => {
                if !matches!(actor, Actor::Member { .. }) {
                    return no("past sessions are a member's to look through");
                }
                let node = match request["node"].as_str().map(NodeId::parse) {
                    Some(Ok(node)) => Some(node),
                    Some(Err(_)) => return no("`node` is not a node's id"),
                    None => None,
                };
                let words = request["words"].as_str().unwrap_or_default().to_owned();
                let source = request["source"].as_str().map(str::to_owned);
                let limit = request["limit"].as_u64().unwrap_or(50).clamp(1, 1_000) as u32;
                let past = self.past.clone();
                match tokio::task::spawn_blocking(move || past.find(&words, node.as_ref(), source.as_deref(), limit)).await {
                    Ok(Ok(mut found)) => {
                        // Each with the thread that went on from it and what
                        // that thread said it did, over time.
                        crate::registry::enrich_sessions(&self.record, &mut found).await;
                        ok(found)
                    }
                    Ok(Err(err)) => no(err),
                    Err(err) => no(err.to_string()),
                }
            }
            // One past session, a page of it, read from its node.
            "session" => {
                if !matches!(actor, Actor::Member { .. }) {
                    return no("past sessions are a member's to read");
                }
                let Some((node, source, session)) = session_of(request) else {
                    return no("name the session: `node`, `source` and `session`");
                };
                let from = request["from"].as_u64().unwrap_or(0);
                let limit = request["limit"].as_u64().map(|limit| limit.min(u32::MAX as u64) as u32);
                match self.past.read(&self.outbox, &node, &source, &session, from, limit).await {
                    Ok(page) => ok(json!({ "from": page.from, "entries": page.entries, "next": page.next })),
                    Err(err) => no(err),
                }
            }
            // Imported past sessions are Memory only: searched and read,
            // never gone on from as a live thread.
            "continue" => no("imported past sessions are memory only: they are searched and read (`recall.search`, `recall.read`), never continued"),
            "secrets" => {
                if !matches!(actor, Actor::Member { .. }) {
                    return no("the names of the secrets are a member's to read");
                }
                // A sign-in under way and pill-router's key are the hub's
                // own, never a member's secret to name: left out, as the
                // registry's read leaves them out.
                let names: Vec<Value> = self
                    .keys
                    .secret_names()
                    .into_iter()
                    .filter(|(name, _)| !crate::oauth::reserved(name) && !crate::way_in::pill_router_reserved(name) && !crate::sandbox_links::reserved_secret(name) && !crate::remote_mcp::reserved(name))
                    // Locked by the Vault password, its name is told only
                    // where Settings is unlocked.
                    .filter(|(name, _)| !self.keys.vault_sealed(name))
                    .map(|(name, version)| json!({ "name": name, "version": version }))
                    .collect();
                ok(names)
            }
            // The records of model requests, newest first: sizes, times and
            // how each ended, never a request's or an answer's text. A
            // thread reads its own.
            "requests" => {
                let asked = match request["thread"].as_str() {
                    Some(id) => match ThreadId::parse(id) {
                        Ok(thread) => Some(thread),
                        Err(_) => return no("`thread` is not a thread's id"),
                    },
                    None => None,
                };
                // A thread reads its own requests and no other's.
                let thread = match &actor {
                    Actor::Member { .. } => asked,
                    Actor::Thread { thread } if asked.as_ref().is_none_or(|asked| asked == thread) => Some(thread.clone()),
                    _ => return no("another thread's requests are a member's to read"),
                };
                let Some(gateway) = &self.gateway else {
                    return no("this hub keeps no gateway for model requests");
                };
                let limit = request["limit"].as_u64().unwrap_or(100) as usize;
                let feed = gateway.feed().clone();
                let read = tokio::task::spawn_blocking(move || feed.requests().read(thread.as_ref(), limit)).await;
                match read {
                    Ok(Ok(records)) => ok(records),
                    Ok(Err(err)) => no(err),
                    Err(err) => no(err.to_string()),
                }
            }
            // The usage dashboard, as a client asks for it
            // (`Wanted::UsageDashboard`), and the usage settings and
            // rebuild: `pill-hub usage`.
            "usage" => {
                let Actor::Member { member } = &actor else {
                    return no("usage is a member's to read");
                };
                // Any member reads; only the owner changes the settings,
                // builds the rollups again or writes the demo's usage.
                let changes = request["rebuild"].as_bool() == Some(true) || request.get("demo").is_some_and(|d| !d.is_null()) || !request["change"].is_null();
                if changes {
                    let id = member.clone();
                    let row = match self.record.read(move |store| store.find::<Member>(id.as_str())).await {
                        Ok(row) => row,
                        Err(err) => return no(err.to_string()),
                    };
                    if !row.is_some_and(|row| row.role == pill_proto::MemberRole::Owner && !row.revoked) {
                        return no(crate::usage::OWNER_ONLY);
                    }
                }
                let usage = self.usage.clone();
                let now = self.record.now();
                let request = request.clone();
                // A dashboard by thread or outcome: through the record's
                // links as they stand, as the member sees them.
                let scope = match dashboard_of(&request, now) {
                    Ok(Some(ask)) => match crate::reads::resolve_usage_event_scope(&self.record, None, &ask.filter, ask.group_by).await {
                        Ok(scope) => scope,
                        Err(err) => return no(err),
                    },
                    Ok(None) => None,
                    Err(err) => return no(err),
                };
                let done = tokio::task::spawn_blocking(move || usage_verb(&usage, &request, now, scope)).await;
                match done {
                    Ok(Ok(value)) => ok(value),
                    Ok(Err(err)) => no(err),
                    Err(err) => no(err.to_string()),
                }
            }
            "gateway" => match &self.gateway {
                Some(gateway) => ok(json!({ "process": gateway.view(), "feed": gateway.feed().view() })),
                None => no("this hub keeps no gateway for model requests"),
            },
            "transcript" => {
                let Some(thread) = request["thread"].as_str().and_then(|id| ThreadId::parse(id).ok()) else {
                    return no("`thread` is not a thread's id");
                };
                let after = request["after"].as_u64().unwrap_or(0);
                let limit = (request["limit"].as_u64().unwrap_or(1_000) as usize).clamp(1, MOST_PIECES);
                let detail = request["detail"].as_bool().unwrap_or(false);
                let transcripts = self.transcripts.clone();
                let read = tokio::task::spawn_blocking(move || transcripts.read(&thread, after, limit, detail)).await;
                match read {
                    Ok(Ok(pieces)) => ok(pieces),
                    Ok(Err(err)) => no(err),
                    Err(err) => no(err.to_string()),
                }
            }
            "nodes" => {
                let (refusals, last) = self.nodes.refused();
                let local = self.local.as_ref().map(|local| local.now());
                ok(json!({ "nodes": self.nodes.list(), "refused": refusals, "last_refused": last, "local": local }))
            }
            "status" => ok(json!({
                "revision": self.record.revision(),
                "nodes_address": self.node_address.to_string(),
                "connected": self.outbox.nodes(),
                "transcripts": self.transcripts.tally(),
                "unread_frames": self.nodes.unread(),
                "models_address": self.gateway.as_ref().map(|gateway| gateway.address().to_string()),
                "clients_address": self.clients.as_ref().map(|clients| clients.address().to_string()),
                // Whether cloud sandboxes' threads reach the gateway, and
                // why not when they cannot.
                "sandbox_model_access": self.way.places.sandbox_links.get().map(|links| links.model_access()),
                // What each connected sandbox's server runs, and whether it
                // is the hub's release.
                "sandbox_node": self.way.places.sandbox_links.get().map(|links| links.node_versions()),
                "up_ms": self.started.elapsed().as_millis() as u64,
            })),
            // The devices that were paired. A device's token is never kept:
            // what is shown is its digest.
            "devices" => ok(self.keys.devices()),
            // What agents' tool calls answered, by tool and by `record_rows`
            // collection, against the inline cap: the member's alone.
            "tool_stats" => {
                if !matches!(actor, Actor::Member { .. }) {
                    return no("the tool payload statistics are the member's");
                }
                ok(self.way.tool_payloads.full())
            }
            // The feed to clients: where it listens and what it has done.
            "clients" => match &self.clients {
                Some(clients) => {
                    let stats = clients.feed.stats();
                    ok(json!({
                        "address": clients.address().to_string(),
                        "revision": stats.rev,
                        "connected": stats.connected,
                        "ever": stats.clients,
                        "refused": stats.refused,
                        "unread_frames": stats.unread_frames,
                        "lagged": stats.lagged,
                        "pieces_in": stats.pieces_in,
                        "piece_frames": stats.piece_frames,
                        "fills": stats.fills,
                        "holes": stats.holes,
                        "commands": stats.commands,
                        "tails": stats.tails,
                    }))
                }
                None => no("no client is let in: PILL_HUB_CLIENTS names where they dial"),
            },
            "commands" => ok(registry()),
            // The queries offered beside the commands, and one of them done
            // as the caller: a thread reads only what its tools may.
            "reads" => ok(pill_proto::reads()),
            "read" => {
                let Some(name) = request["name"].as_str() else {
                    return no("`name` is missing: which read (`pill-hub get reads` lists them)");
                };
                let with = crate::registry::ReadWith {
                    now: self.clock.now(),
                    transcripts: Some(&self.transcripts),
                    past: Some(&self.past),
                    places: Some(&self.way.places),
                    way: Some(&self.way),
                    stores: self.way.stores.get(),
                    decider: Some(&self.decider),
                    outbox: Some(&self.outbox),
                };
                match Box::pin(crate::board::read(&self.record, &with, &actor, name, request["args"].clone())).await {
                    Ok(answer) => ok(answer),
                    Err(why) => no(why),
                }
            }
            // Every setting, with the schemas of the commands that change it.
            "settings" => ok(pill_proto::settings_json()),
            // What a thread's harness is offered: how many tools, their size
            // as a node is sent them, and the list's name. With a thread:
            // that thread's own list (its tier, and only the integrations it
            // is offered); without one: the whole catalog.
            "tools" => {
                let asked = match request.get("thread").filter(|thread| !thread.is_null()) {
                    Some(thread) => match thread.as_str().map(ThreadId::parse) {
                        Some(Ok(thread)) => Some(thread),
                        _ => return no("`thread` is not a thread's id"),
                    },
                    None => None,
                };
                let (count, bytes, list) = match asked {
                    Some(thread) => {
                        let (digest, tools) = self.tools.list_for(&thread).await;
                        (tools.len(), serde_json::to_vec(&tools).map(|bytes| bytes.len()).unwrap_or(0), digest)
                    }
                    None => {
                        let (count, bytes) = self.tools.size();
                        (count, bytes, self.tools.digest().to_owned())
                    }
                };
                ok(json!({ "tools": count, "bytes": bytes, "list": list }))
            }
            // Answers once the hub has dealt with everything it had heard
            // of before this, and every piece it had taken is written: what
            // its start puts right too, as [`crate::Hub::settle`].
            "settle" => {
                self.sweeps.settled().await;
                self.transcripts.flush().await;
                self.routines.settle().await;
                let (done, wait) = oneshot::channel();
                if self.runner.send(Msg::Settle(done)).is_ok() {
                    let _ = wait.await;
                }
                self.routines.settle().await;
                ok(json!({ "revision": self.record.revision() }))
            }
            other => no(format!("`{other}` is not something this socket does")),
        }
    }

    /// A row as a reader is to see it.
    fn current(&self, row: AnyRow) -> AnyRow {
        self.transcripts.current(row)
    }

    // --------------------------------------------------------------- commands

    /// A thread's `command` or `read`, done as the same tool call from its
    /// harness ([`crate::tools::Tools::run_for_socket`]), answered as the
    /// socket answers any: what it gave back, or why not, with the refusal
    /// whole where the record refused it. Its `id` names the call, so the
    /// same one sent again is done once; left out, the call is new.
    async fn as_tool(&self, thread: &ThreadId, read: bool, request: &Value) -> Value {
        let Some(name) = request["name"].as_str() else {
            return match read {
                true => no("`name` is missing: which read (`pill-hub get reads` lists them)"),
                false => refused(&Rejected::invalid("`name` is missing: the command's name")),
            };
        };
        if !read && request.get("expect").is_some_and(|expect| !expect.is_null() && expect.as_array().is_none_or(|rows| !rows.is_empty())) {
            return refused(&Rejected::not_allowed(EXPECT_REFUSED));
        }
        let arguments = request.get("args").cloned().unwrap_or(Value::Null);
        let call = match request["id"].as_str().map(str::trim).filter(|id| !id.is_empty()) {
            Some(id) => format!("socket:{id}"),
            None => format!("socket:{}", crate::keys::random_hex(16).unwrap_or_else(|_| format!("{}-{}", self.clock.now(), next_call()))),
        };
        let (content, error) = self.tools.run_for_socket(thread, read, name, arguments, call).await;
        match error {
            None => ok(serde_json::from_str::<Value>(&content).unwrap_or(Value::String(content))),
            Some(why) => match refusal_in(&why) {
                // The refusal whole, and the words with any hint the tool
                // gave beside it (what the thread is offered of a kind).
                Some((rejected, words)) => json!({ "ok": false, "error": words, "rejected": rejected }),
                None => no(why),
            },
        }
    }

    /// The hub's demo seat (`PILL_HUB_DEMO_SEATS=1`, the local key): an
    /// `ask.raise` whose parts name a payment provider's request, as the hub
    /// raises it from a thread's spend request (`integrations::stripe_link`),
    /// so a demo can picture one without a payment provider; and what a check
    /// of a profile's sign-in found (`hub.integration_profile_checked`), so a
    /// demo or a test can stage a profile signed in without a machine to
    /// check it (a new one starts unchecked, `itm_01MA7KBN3MNKNZXSTJW38FBPSA`).
    /// Nothing else: every other command is refused, and the way in is never
    /// taken as the hub (it refuses the hub's own doing).
    async fn hub_seat_command(&self, request: &Value) -> Result<Applied, Rejected> {
        if !seats_open() {
            return Err(Rejected::not_allowed("the hub's seat is taken only while PILL_HUB_DEMO_SEATS=1"));
        }
        let name = request["name"].as_str().unwrap_or_default();
        let args = request.get("args").cloned().unwrap_or_else(|| json!({}));
        let command = crate::tool_args::command(name, args).map_err(|err| Rejected::invalid(format!("`{name}`: {err}")))?;
        match &command {
            Command::HubIntegrationProfileChecked(_) => {}
            Command::AskRaise(raise) => {
                if raise.thread.is_none() || !raise.parts.iter().any(|p| p.spec.names_spend_provider()) {
                    return Err(Rejected::not_allowed("the hub's seat raises a payment provider's ask on a thread alone"));
                }
                // Never an outward action's id nor a lease's vault or lease: what
                // the record stamps and the hub keeps (NI-P3) is no demo's to name.
                if let Some(field) = raise.parts.iter().find_map(|p| p.spec.names_hub_only()) {
                    return Err(Rejected::not_allowed(format!("the hub's seat never names `{field}`: the hub's alone")));
                }
            }
            _ => return Err(Rejected::not_allowed(format!("the hub's seat raises a payment provider's ask or says what a profile's check found, never `{name}`"))),
        }
        self.record.hub(format!("demo-hub-seat:{}", self.way.fresh_ulid()), command).await
    }

    async fn command(&self, actor: Actor, request: &Value) -> Result<Applied, Rejected> {
        let Some(name) = request["name"].as_str() else {
            return Err(Rejected::invalid("`name` is missing: the command's name"));
        };
        let args = request.get("args").cloned().unwrap_or_else(|| json!({}));
        let id = request["id"].as_str().map(str::to_owned);
        let expect: Vec<Expect> = match request.get("expect") {
            Some(expect) => serde_json::from_value(expect.clone()).map_err(|err| Rejected::invalid(format!("`expect`: {err}")))?,
            None => Vec::new(),
        };
        // `expect` is a member's compare-and-set: a failed one answers with
        // the rows it names. A thread (by its token or a seat) or an
        // outside caller is refused for sending it, before anything is
        // read, as the record refuses it too.
        if !expect.is_empty() && !matches!(actor, Actor::Member { .. } | Actor::Hub) {
            return Err(Rejected::not_allowed(EXPECT_REFUSED));
        }
        self.way.send(actor, id, name, args, expect).await
    }

    // ------------------------------------------------------------------- feed

    async fn changes(
        &self,
        rev: Revision,
        collections: Vec<SyncCollection>,
        events: bool,
    ) -> Result<(Revision, Vec<Change>, Vec<pill_proto::Event>), String> {
        let read = self
            .record
            .read(move |store| {
                let mut changes = Vec::new();
                for collection in collections {
                    changes.extend(store.changes_since(collection, rev)?);
                }
                let events = if events { store.events_since(rev)? } else { Vec::new() };
                Ok((store.revision(), changes, events))
            })
            .await
            .map_err(|err| err.to_string())?;
        let (now, changes, events) = read;
        let changes = changes
            .into_iter()
            .map(|change| match change {
                Change::Put { row } => Change::Put { row: self.current(row) },
                gone => gone,
            })
            .collect();
        Ok((now, changes, events))
    }

    /// Sends what changed after `rev`, and then each further change as it
    /// happens, until the caller hangs up.
    async fn follow<R, W>(&self, request: &Value, lines: &mut tokio::io::Lines<BufReader<R>>, write: &mut W)
    where
        R: AsyncRead + Unpin + Send,
        W: AsyncWrite + Unpin + Send,
    {
        let mut rev = revision_of(request);
        let collections = collections_of(request);
        let events = request["events"].as_bool().unwrap_or(false);
        let mut watch = self.record.follow();
        let mut first = true;
        loop {
            if first || self.record.revision() != rev {
                let Ok((now, changes, appended)) = self.changes(rev, collections.clone(), events).await else {
                    return;
                };
                if first || now != rev {
                    let mut line = json!({ "ok": true, "rev": now, "changes": changes });
                    if events {
                        line["events"] = json!(appended);
                    }
                    if send(write, &line).await.is_err() {
                        return;
                    }
                }
                rev = now;
                first = false;
            }
            tokio::select! {
                changed = watch.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    // A burst of changes is one line.
                    tokio::time::sleep(FOLLOW_EVERY).await;
                }
                line = lines.next_line() => {
                    if !matches!(line, Ok(Some(_))) {
                        return;
                    }
                }
            }
        }
    }
}

/// A refusal as a tool call gives it (`tools::refusal`: the reason in
/// words, then the refusal whole on a line of its own), read back whole
/// wherever it sits among other lines (a hint after it, as an integration's
/// refusal adds what the thread is offered); with the words, the refusal's
/// line taken out. None when no refusal is in it.
fn refusal_in(why: &str) -> Option<(Rejected, String)> {
    why.lines().filter(|line| line.starts_with('{')).find_map(|line| {
        let rejected: Rejected = serde_json::from_str(line).ok()?;
        why.contains(&crate::tools::refusal(&rejected)).then(|| (rejected, why.replacen(&format!("\n{line}"), "", 1)))
    })
}

/// A number for a thread's call that names none, where no random bytes
/// could be had: never the same twice while the hub runs.
fn next_call() -> u64 {
    static CALLS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    CALLS.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

fn revision_of(request: &Value) -> Revision {
    Revision(request["rev"].as_u64().unwrap_or(0))
}

fn collections_of(request: &Value) -> Vec<SyncCollection> {
    let named: Option<Vec<SyncCollection>> =
        request.get("collections").and_then(|named| serde_json::from_value(named.clone()).ok());
    named.unwrap_or_else(|| SyncCollection::ALL.to_vec())
}

async fn send<W: AsyncWrite + Unpin>(write: &mut W, value: &Value) -> std::io::Result<()> {
    let mut line = serde_json::to_vec(value).unwrap_or_default();
    line.push(b'\n');
    write.write_all(&line).await
}

/// The node, source and session a request names.
fn session_of(request: &Value) -> Option<(NodeId, String, String)> {
    let node = NodeId::parse(request["node"].as_str()?).ok()?;
    let source = request["source"].as_str().filter(|source| !source.is_empty())?.to_owned();
    let session = request["session"].as_str().filter(|session| !session.is_empty())?.to_owned();
    Some((node, source, session))
}

/// `usage`: `{"range", "tz", "group_by", "filter"}` reads the dashboard;
/// `{"settings": true, "change"?}` the settings; `{"rebuild": true}` builds
/// the rollups again from the events.
fn usage_verb(usage: &crate::usage::Requests, request: &Value, now: pill_proto::Millis, scope: Option<std::sync::Arc<crate::usage::scope::EventScope>>) -> Result<Value, String> {
    if request["rebuild"].as_bool() == Some(true) {
        return usage.rebuild();
    }
    if let Some(demo) = request.get("demo").filter(|d| !d.is_null()) {
        return usage.demo(demo["days"].as_i64(), demo["live"].as_u64().unwrap_or(3), now);
    }
    if request["settings"].as_bool() == Some(true) || !request["change"].is_null() {
        let change: Option<pill_proto::usage::UsageChange> = match &request["change"] {
            Value::Null => None,
            change => Some(serde_json::from_value(change.clone()).map_err(|err| format!("`change`: {err}"))?),
        };
        return usage.settings(change.as_ref());
    }
    let Some(mut ask) = dashboard_of(request, now)? else { return Err("not a usage read".into()) };
    ask.scope = scope;
    Ok((*usage.dashboard(&ask)?).clone())
}

/// The dashboard a `usage` request asks for; none when it asks for the
/// settings, a rebuild or the demo's usage.
fn dashboard_of(request: &Value, now: pill_proto::Millis) -> Result<Option<crate::usage::read::Ask>, String> {
    if request["rebuild"].as_bool() == Some(true) || request.get("demo").is_some_and(|d| !d.is_null()) || request["settings"].as_bool() == Some(true) || !request["change"].is_null() {
        return Ok(None);
    }
    let range = match &request["range"] {
        Value::Null => pill_proto::usage::UsageRange::D30,
        Value::String(text) => pill_proto::usage::UsageRange::parse(text).ok_or_else(|| format!("`range` is one of 24h, 7d, 30d, 90d, all, not {text:?}"))?,
        other => serde_json::from_value(other.clone()).map_err(|err| format!("`range`: {err}"))?,
    };
    let group_by = match request["group_by"].as_str().or(request["groupBy"].as_str()) {
        None => pill_proto::usage::UsageGroup::Model,
        Some(text) => pill_proto::usage::UsageGroup::parse(text).ok_or_else(|| format!("`group_by` is one of model, provider, harness, role, project, thread, outcome, not {text:?}"))?,
    };
    let tz = request["tz"].as_str().map(str::to_owned);
    if let Some(tz) = &tz {
        if crate::usage::zone::Zone::parse(tz).is_none() {
            return Err(format!("{tz:?} is not a time zone the database knows"));
        }
    }
    let filter = match &request["filter"] {
        Value::Null => pill_proto::usage::UsageFilter::default(),
        filter => serde_json::from_value(filter.clone()).map_err(|err| format!("`filter`: {err}"))?,
    };
    Ok(Some(crate::usage::read::Ask { range, tz, group_by, filter, now, scope: None }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn missing() -> Rejected {
        Rejected::not_found(RowRef::new(RowKind::Connection, "con_01M9A5T4XQ0S44Q5BAK8ENDVZC"))
    }

    #[test]
    fn a_tools_refusal_is_read_back_whole_with_its_hint_kept() {
        // As the record refuses: the words, then the refusal.
        let plain = crate::tools::refusal(&missing());
        assert_eq!(refusal_in(&plain), Some((missing(), missing().to_string())));
        // As an integration is refused: a hint follows, and stays in the words.
        let hinted = format!("{plain}\nNo connections are offered to this thread.");
        let (rejected, words) = refusal_in(&hinted).expect("read back");
        assert_eq!(rejected, missing());
        assert_eq!(words, format!("{missing}\nNo connections are offered to this thread.", missing = missing()));
        assert!(!words.contains('{'), "{words}");
        // Words alone, or a line that only looks like one, are no refusal.
        assert_eq!(refusal_in("`hub_status` is not one of this thread's tools"), None);
        let forged = format!("something else\n{}", serde_json::to_string(&missing()).unwrap());
        assert_eq!(refusal_in(&forged), None, "the words must be the refusal's own");
    }
}
