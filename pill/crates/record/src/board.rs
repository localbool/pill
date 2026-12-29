//! Reading a project's agent board. Reads are queries, not commands: the
//! hub answers them for a thread's tools, a client's `get` and the local
//! socket alike, each from one read of the record.
//!
//! Every read is a walk along an index (`schema.rs`): a board's channels by
//! path, a channel's threads or a thread's replies by seq, the whole board
//! by seq (the firehose), labels by key and value, the words of every
//! message through the search index. A page is found from a seq the reader
//! holds, never by an OFFSET, so a read costs what it returns, not what the
//! board holds.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use pill_proto::*;
use rusqlite::types::Value as Sql;
use rusqlite::{params_from_iter, Connection};
use serde::Serialize;

use crate::ctx::{self, R};
use crate::schema;

/// How many rows one walk reads at a time.
const CHUNK: usize = 256;
/// The most rows one read looks at for a filtered page before it stops and
/// says where to go on from.
const SCAN_MOST: usize = 20_000;
/// The most labelled roots whose replies a label walk follows.
const LABEL_ROOTS: usize = 500;

// ------------------------------------------------------------ small finds

fn posts_where(conn: &Connection, cond: &str, params: &[Sql]) -> R<Vec<BoardPost>> {
    ctx::list(conn, cond, params)
}

/// The message with this seq on a project's board.
pub(crate) fn post_at(conn: &Connection, project: &ProjectId, seq: u64) -> R<Option<BoardPost>> {
    Ok(posts_where(conn, "project = ? AND seq = ?", &[Sql::Text(project.to_string()), Sql::Integer(seq as i64)])?.pop())
}

/// A channel by its path.
pub(crate) fn channel_at(conn: &Connection, project: &ProjectId, path: &str) -> R<Option<BoardChannel>> {
    Ok(ctx::list::<BoardChannel>(conn, "project = ? AND path = ?", &[Sql::Text(project.to_string()), Sql::Text(path.to_owned())])?.pop())
}

/// A channel's id typed where a channel's path goes: `bch_` and a ULID,
/// in any case (a path is lowercased before it gets here), with a leading
/// `#` dropped. Text of any other shape is no id.
pub fn channel_id_named(text: &str) -> Option<BoardChannelId> {
    let text = text.trim().trim_start_matches('#');
    let prefix = text.get(..BoardChannelId::PREFIX.len())?;
    if !prefix.eq_ignore_ascii_case(BoardChannelId::PREFIX) {
        return None;
    }
    let ulid = &text[BoardChannelId::PREFIX.len()..];
    BoardChannelId::parse(&format!("{}{}", BoardChannelId::PREFIX, ulid.to_ascii_uppercase())).ok()
}

/// A channel of `project` by its id: none when the id is unknown or names
/// another project's channel, alike, so a read never learns whether a
/// channel exists elsewhere.
pub(crate) fn channel_with_id(conn: &Connection, project: &ProjectId, id: &BoardChannelId) -> R<Option<BoardChannel>> {
    Ok(ctx::get::<BoardChannel>(conn, id.as_str())?.filter(|c| &c.project == project))
}

/// The refusal for a channel id that names no channel of this board the
/// caller may read. Said the same for an unknown id, another project's,
/// and one whose channel the caller may not read, so none of them tells a
/// caller that a channel exists, nor where.
pub(crate) fn no_channel_with_id<T>(id: &BoardChannelId) -> R<T> {
    ctx::no(Rejected::board(
        BoardReason::NotFound,
        format!("no channel with the id {id} is on this project's board: name a channel by its path (like waves/active); board_list_channels lists each channel's path"),
        vec!["pill board channels".into()],
    ))
}

/// A channel of `project` named by its id, `typed` as the caller wrote
/// it. The channel with that id on this board first, so nothing shadows
/// it; else a channel whose path is literally that id (made before ids
/// were refused as paths); else refused, never read as a new path. With
/// a `gate`, a channel the caller may not read is refused the same way.
pub(crate) fn channel_by_id(conn: &Connection, project: &ProjectId, id: &BoardChannelId, typed: &str, gate: Option<&ReadGate>) -> R<BoardChannel> {
    let found = match channel_with_id(conn, project, id)? {
        Some(channel) => Some(channel),
        None => channel_at(conn, project, &typed.trim().trim_start_matches('#').to_lowercase())?,
    };
    match found {
        Some(channel) if gate.is_none_or(|g| g.allows(&channel.path)) => Ok(channel),
        _ => no_channel_with_id(id),
    }
}

/// A scope as the board knows it: one channel named by its id (`bch_…`)
/// becomes that channel's path, so grants, watches and reads see the
/// path; an id that names no channel of `project` (that `gate`, when
/// given, lets the caller read) is refused. Every other scope is as given.
pub(crate) fn resolve_scope(conn: &Connection, project: &ProjectId, scope: BoardScope, gate: Option<&ReadGate>) -> R<BoardScope> {
    let BoardScope::Channel(path) = &scope else { return Ok(scope) };
    let Some(id) = channel_id_named(path) else { return Ok(scope) };
    Ok(BoardScope::Channel(channel_by_id(conn, project, &id, path, gate)?.path))
}

/// The threads of one project with a handle, as `viewer` may see them: a
/// handle never names a thread of another project, and a thread in a
/// sealed compartment is never found by one outside it (nor the other way
/// round). With no viewer (the member, the hub) every thread of the
/// project is found.
pub(crate) fn threads_with_handle(conn: &Connection, project: &ProjectId, handle: &str, viewer: Option<&Thread>) -> R<Vec<Thread>> {
    let found: Vec<Thread> = ctx::list(conn, "handle = ? AND project = ?", &[Sql::Text(handle.to_owned()), Sql::Text(project.to_string())])?;
    let Some(viewer) = viewer else { return Ok(found) };
    let look = crate::registry::Look(conn);
    let mine = reaching_of(viewer, &look)?;
    let mut out = Vec::with_capacity(found.len());
    for t in found {
        if t.id == viewer.id || sees_thread(&mine, &reaching_of(&t, &look)?) {
            out.push(t);
        }
    }
    Ok(out)
}

/// The thread a viewer is, when it is one.
pub(crate) fn viewer_of(conn: &Connection, actor: &Actor) -> R<Option<Thread>> {
    match actor {
        Actor::Thread { thread } => ctx::get::<Thread>(conn, thread.as_str()),
        _ => Ok(None),
    }
}

/// The newest seq a project's board has given out, zero for an empty board:
/// its newest message's, or the floor a rollback of the record left
/// (`schema::ensure_rollback_tables`) where that is past it, so the seq of a
/// message lost is never another's.
pub(crate) fn head(conn: &Connection, project: &ProjectId) -> R<u64> {
    let sql = format!(
        "SELECT MAX(COALESCE((SELECT MAX(seq) FROM {} WHERE project = ?1), 0), COALESCE((SELECT seq FROM board_seq_floor WHERE project = ?1), 0))",
        schema::table(RowKind::BoardPost)
    );
    let n: i64 = conn.prepare_cached(&sql)?.query_row([project.as_str()], |row| row.get(0))?;
    Ok(n.max(0) as u64)
}

/// A task's title: the first line of its brief.
pub fn title_of(post: &BoardPost) -> String {
    let line = post.body.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let line = line.trim_start_matches('#').trim();
    let mut out: String = line.chars().take(120).collect();
    if line.chars().count() > 120 {
        out.push('\u{2026}');
    }
    out
}

// ---------------------------------------------------------------- matching

/// A filter made ready to test messages with.
#[derive(Clone, Debug)]
pub struct Matcher {
    pub scope: BoardScope,
    pub by: Vec<String>,
    pub labels: Vec<LabelMatch>,
    pub text: Option<String>,
    pub re: Option<u64>,
    pub mention: Option<Option<ThreadId>>,
    pub notices: bool,
}

impl Matcher {
    /// `me` is the caller's handle, for `by: me` and `mentions: me`.
    /// `viewer` is the thread reading, when it is one: a `mentions` handle
    /// is resolved only among the threads of `project` it may see.
    pub(crate) fn compile(conn: &Connection, project: &ProjectId, viewer: Option<&Thread>, scope: BoardScope, filter: &BoardFilter, me: Option<&str>) -> R<Matcher> {
        let resolve = |h: &str| -> String {
            match (h.trim(), me) {
                ("me", Some(me)) => me.to_owned(),
                (h, _) => normalize_handle(h),
            }
        };
        let labels = match filter.label_matches() {
            Ok(labels) => labels,
            Err(why) => return ctx::invalid(why),
        };
        let mention = match &filter.mentions {
            None => None,
            Some(h) => {
                let handle = resolve(h);
                let found = threads_with_handle(conn, project, &handle, viewer)?;
                Some(found.into_iter().next().map(|t| t.id))
            }
        };
        Ok(Matcher {
            scope,
            by: filter.by.iter().map(|h| resolve(h)).filter(|h| !h.is_empty()).collect(),
            labels,
            text: filter.text.as_ref().map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty()),
            re: filter.re,
            mention,
            notices: true,
        })
    }

    pub fn everything() -> Matcher {
        Matcher { scope: BoardScope::All, by: Vec::new(), labels: Vec::new(), text: None, re: None, mention: None, notices: true }
    }

    /// Whether it keeps every message of its scope: no author, label,
    /// text, thread or mention asked, notices kept.
    pub fn filters_none(&self) -> bool {
        self.by.is_empty() && self.labels.is_empty() && self.text.is_none() && self.re.is_none() && self.mention.is_none() && self.notices
    }

    pub fn needs_root(&self) -> bool {
        !self.labels.is_empty()
    }

    /// Whether a message matches. `root` is its thread's root, for label
    /// matching on a reply; none for a root.
    pub fn matches(&self, post: &BoardPost, root: Option<&BoardPost>) -> bool {
        if !self.scope.covers(&post.path) {
            return false;
        }
        if !self.notices && post.kind == BoardPostKind::Notice {
            return false;
        }
        if !self.by.is_empty() && !self.by.contains(&post.handle) {
            return false;
        }
        if let Some(re) = self.re {
            if post.thread_seq() != re {
                return false;
            }
        }
        if let Some(text) = &self.text {
            if !post.body.to_lowercase().contains(text.as_str()) {
                return false;
            }
        }
        if let Some(mention) = &self.mention {
            match mention {
                Some(thread) if post.mentions.contains(thread) => {}
                _ => return false,
            }
        }
        for label in &self.labels {
            let own = label.matches(&post.labels);
            let theirs = root.is_some_and(|root| label.matches(&root.labels));
            if !own && !theirs {
                return false;
            }
        }
        true
    }
}

/// Roots read once for a run of label matching.
#[derive(Default)]
pub(crate) struct Roots(HashMap<BoardPostId, Option<BoardPost>>);

impl Roots {
    pub(crate) fn of(&mut self, conn: &Connection, post: &BoardPost) -> R<Option<BoardPost>> {
        let Some(parent) = &post.parent else { return Ok(None) };
        if let Some(found) = self.0.get(parent) {
            return Ok(found.clone());
        }
        let found = ctx::get::<BoardPost>(conn, parent.as_str())?;
        self.0.insert(parent.clone(), found.clone());
        Ok(found)
    }
}

// ------------------------------------------------------------------ grants

/// Who a grant may name, for one caller.
#[derive(Clone, Debug, Default)]
pub struct Who {
    pub thread: Option<ThreadId>,
    pub role: Option<RoleId>,
    pub outside: Option<String>,
    /// Any thread of `role`, whichever holds the seat: a grant to every
    /// thread (`GrantPrincipal::Threads`) names it as it names each of
    /// them, a grant to one thread never.
    pub any_thread: bool,
}

/// The grant that decides for a caller on a channel: the most specific
/// pattern, then the closest principal. None: the defaults hold.
pub fn grant_for<'a>(grants: &'a [BoardGrant], who: &Who, path: &str) -> Option<&'a BoardGrant> {
    grants
        .iter()
        .filter(|g| match &g.principal {
            GrantPrincipal::Thread { thread } => who.thread.as_ref() == Some(thread),
            GrantPrincipal::Role { role } => who.role.as_ref() == Some(role),
            GrantPrincipal::Outside { name } => who.outside.as_deref() == Some(name.as_str()),
            GrantPrincipal::Threads => who.thread.is_some() || who.any_thread,
        })
        .filter_map(|g| BoardScope::parse(&g.pattern).ok().filter(|s| s.covers(path)).map(|s| (g, s.weight(), g.principal.closeness())))
        .max_by_key(|(g, weight, close)| (*weight, *close, g.at))
        .map(|(g, _, _)| g)
}

pub(crate) fn grants(conn: &Connection, project: &ProjectId) -> R<Vec<BoardGrant>> {
    ctx::list(conn, "project = ?", &[Sql::Text(project.to_string())])
}

/// What one caller may read of one project's board: the grants that
/// narrow (or, for an outside caller, open) `read`, decided per channel.
#[derive(Clone, Debug)]
pub struct ReadGate {
    /// Members and the hub read everything.
    everything: bool,
    who: Who,
    grants: Vec<BoardGrant>,
    /// Whether a channel no grant covers is read: a thread's own board is,
    /// an outside caller's never.
    default: bool,
}

impl ReadGate {
    /// A gate that lets everything through.
    pub fn open() -> ReadGate {
        ReadGate { everything: true, who: Who::default(), grants: Vec::new(), default: true }
    }

    /// Whether it lets every channel through (the member and the hub).
    pub fn reads_everything(&self) -> bool {
        self.everything
    }

    /// Whether every channel may be read: it reads everything, or it reads
    /// what no grant covers and every grant naming its reader gives `read`
    /// (a seat no grant narrows). Counts then need no channel's path.
    pub fn allows_every_channel(&self) -> bool {
        self.everything || (self.default && self.grants.iter().filter(|g| grant_names(g, &self.who)).all(|g| g.perms.contains(&BoardPerm::Read)))
    }

    /// Whether the channel at `path` may be read.
    pub fn allows(&self, path: &str) -> bool {
        if self.everything {
            return true;
        }
        match grant_for(&self.grants, &self.who, path) {
            Some(grant) => grant.perms.contains(&BoardPerm::Read),
            None => self.default,
        }
    }

    /// Whether anything at all of the board may be read: some grant gives
    /// `read`, or the default does.
    pub fn any(&self) -> bool {
        self.everything || self.default || self.grants.iter().any(|g| grant_names(g, &self.who) && g.perms.contains(&BoardPerm::Read))
    }

    /// Whether a scope may be read as asked: one channel by itself, a
    /// subtree or the whole board when anything in it may be (its
    /// messages are then sifted one by one with [`ReadGate::allows`]).
    pub fn allows_scope(&self, scope: &BoardScope) -> bool {
        match scope {
            BoardScope::Channel(path) => self.allows(path),
            BoardScope::All => self.any(),
            // A subtree: its base may be read, or a grant gives `read`
            // somewhere inside it.
            BoardScope::Subtree(base) => {
                self.everything
                    || self.allows(base)
                    || self.grants.iter().any(|g| {
                        grant_names(g, &self.who)
                            && g.perms.contains(&BoardPerm::Read)
                            && match BoardScope::parse(&g.pattern) {
                                Ok(BoardScope::Channel(p) | BoardScope::Subtree(p)) => scope.covers(&p),
                                _ => false,
                            }
                    })
            }
        }
    }
}

fn grant_names(g: &BoardGrant, who: &Who) -> bool {
    match &g.principal {
        GrantPrincipal::Thread { thread } => who.thread.as_ref() == Some(thread),
        GrantPrincipal::Role { role } => who.role.as_ref() == Some(role),
        GrantPrincipal::Outside { name } => who.outside.as_deref() == Some(name.as_str()),
        GrantPrincipal::Threads => who.thread.is_some() || who.any_thread,
    }
}

/// Whether `project` is there and on `row`'s side of every sealed wall
/// (`sees_thread`, both ways: a sealed compartment's from outside it, an
/// open one from sealed work): what a thread outside it may name of it.
pub(crate) fn project_seen_by(conn: &Connection, row: &Thread, project: &ProjectId) -> R<bool> {
    if ctx::get::<Project>(conn, project.as_str())?.is_none() {
        return Ok(false);
    }
    let look = crate::registry::Look(conn);
    let work = Reaching::work(reach_ctx_of(Some(project), &look)?);
    Ok(sees_thread(&reaching_of(row, &look)?, &work))
}

/// Whether a thread is the owner's own and outside any project (his
/// assistant thread, one he had, a helper of one outside projects, a run
/// of a routine of his): the one thread that works on other projects'
/// boards. A contact's conversation or routine, any other thread outside
/// projects and every project's thread are not.
pub(crate) fn owners_outside_projects(conn: &Connection, row: &Thread) -> R<bool> {
    Ok(row.project.is_none() && crate::reduce::assistant::Owners::of(conn)?.whose(row)?.owners())
}

/// Whether `row` works on `project`'s board from outside it, as the
/// owner's own thread outside projects does: false for any other thread.
/// For the owner's own, a project that is not there and one across a
/// sealed compartment it does not see are refused alike, as no project.
pub(crate) fn owners_board(conn: &Connection, row: &Thread, project: &ProjectId) -> R<bool> {
    if !owners_outside_projects(conn, row)? {
        return Ok(false);
    }
    if !project_seen_by(conn, row, project)? {
        return ctx::no(Rejected::NotFound { row: RowRef::new(RowKind::Project, project.to_string()) });
    }
    Ok(true)
}

/// The read gate of a caller on a project's board. A thread of another
/// project and a routine's run read nothing; the owner's own thread
/// outside projects reads any project's board it may see, as that
/// project's threads do (`owners_board`).
pub(crate) fn read_gate(conn: &Connection, project: &ProjectId, reader: &Actor) -> R<ReadGate> {
    let (who, default) = match reader {
        // A page reads its own project's board (`sidebar_page::page_may`
        // holds where it writes), as the member it is viewed by does.
        Actor::Member { .. } | Actor::Hub | Actor::Page { .. } => return Ok(ReadGate::open()),
        Actor::Routine { .. } => return ctx::not_allowed("a routine's run reads no board"),
        Actor::Thread { thread } => {
            let row: Thread = ctx::need(conn, thread.as_str())?;
            // A straddler reads no project's board, its own included: each
            // reads word for word as one that is not there.
            if crate::reduce::reach::straddles_at(&row, &crate::registry::Look(conn))? {
                return ctx::no(Rejected::NotFound { row: RowRef::new(RowKind::Project, project.to_string()) });
            }
            if row.project.as_ref() != Some(project) && !owners_board(conn, &row, project)? {
                return ctx::not_allowed("a thread reads its own project's board");
            }
            (Who { thread: Some(row.id.clone()), role: row.role.clone(), ..Who::default() }, true)
        }
        Actor::Outside { name } => (Who { outside: Some(name.clone()), ..Who::default() }, false),
    };
    Ok(ReadGate { everything: false, who, grants: grants(conn, project)?, default })
}

/// The read gate of a project's role seat as a whole, whichever thread
/// holds it: what the project's periodic check-in reads of the board for
/// its Hive before any thread of it runs. Grants to the role and to every
/// thread count, a grant to one thread never; a channel no grant covers is
/// read, as a thread of the project reads its own board. No role: the
/// grants to every thread alone.
pub(crate) fn seat_read_gate(conn: &Connection, project: &ProjectId, role: Option<RoleId>) -> R<ReadGate> {
    Ok(ReadGate { everything: false, who: Who { role, any_thread: true, ..Who::default() }, grants: grants(conn, project)?, default: true })
}

/// The read gate of `who` on a project's board as one of its threads,
/// with no row to read it from: a thread not made yet in a role
/// (`handoff::Recipient::ToBe`). The project's grants decide, and a
/// channel none covers is read, as for any thread of it.
pub(crate) fn gate_of(conn: &Connection, project: &ProjectId, who: Who) -> R<ReadGate> {
    Ok(ReadGate { everything: false, who, grants: grants(conn, project)?, default: true })
}

// ------------------------------------------------------------------- reads

/// One thread of a channel, as a channel read gives it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ThreadSummary {
    /// Its root as it is now, whatever `before` the read was given (see
    /// [`read`]).
    pub root: BoardPost,
    pub replies: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last: Option<BoardPost>,
    /// Reading on `after` a seq: the message that brought this thread into
    /// the page (the first of it past `after`). A page cut short reads on
    /// from the last kept thread's, so the next page skips none.
    #[serde(skip)]
    pub moved: Option<u64>,
}

/// What a board read answers.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct BoardView {
    pub project: ProjectId,
    /// The board's newest seq.
    pub head: u64,
    /// `threads` (a channel), `thread` (one thread) or `stream` (a subtree or the firehose).
    pub shape: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel: Option<BoardChannel>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<BoardPost>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub threads: Vec<ThreadSummary>,
    pub posts: Vec<BoardPost>,
    /// More lie beyond these in the direction read.
    pub more: bool,
    /// One thread read on (oldest first) with `more`: how many of its
    /// messages lie past `cursor` (below `before`, when given), counted
    /// when the read filters none out, so a caller knows the thread has
    /// replies yet to page through, not only ones yet to come.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining: Option<u64>,
    /// One thread read for its newest reply alone (`latest_only`): `more`
    /// there means an older reply matches, behind the one given, never
    /// replies past `cursor` (its newest), so the read on stays a wait.
    #[serde(skip)]
    pub latest_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lease: Option<ClaimView>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub schedules: Vec<BoardSchedule>,
    /// The newest seq this read reached: give it as `after` to read on.
    pub cursor: u64,
    /// The `before` that bounded an `after` read, kept for `next`.
    #[serde(skip)]
    pub upto: Option<u64>,
    /// Reading back with `more`: the oldest seq this read looked at, every
    /// one from it up having been looked at. Give it as `before` to read on
    /// back, even from a page a scan budget left empty.
    #[serde(skip)]
    pub back: Option<u64>,
    /// A read of `threads`: the seqs asked that name no thread the caller
    /// may read, never told apart (none there, or behind a grant or seal).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<u64>,
    /// A read of `threads` on `after` a seq: the root seqs of the threads
    /// asked that have nothing matching since.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unchanged: Vec<u64>,
    /// A read of `threads`: the seqs asked, in the order asked, left for
    /// the next page once the read's one scan budget ([`SCAN_MOST`]) was
    /// spent. Neither read nor `unchanged`: the hub names them as the
    /// threads left off (`remaining_threads`).
    #[serde(skip)]
    pub deferred: Vec<u64>,
}

/// What to read.
#[derive(Clone, Debug)]
pub struct BoardQuery {
    pub project: ProjectId,
    pub scope: BoardScope,
    pub thread: Option<u64>,
    pub matcher: Matcher,
    pub after: Option<u64>,
    /// Only messages below this seq (and the root of the `thread` asked
    /// for, wherever it is), each as it is now: see [`read`].
    pub before: Option<u64>,
    pub limit: u32,
}

/// The messages a `board.read` gives: `limit`, or [`BOARD_READ_DEFAULT`]
/// when it names none (or 0); never past [`BOARD_READ_MOST`].
pub fn read_limit(asked: Option<u32>) -> u32 {
    match asked {
        None | Some(0) => BOARD_READ_DEFAULT,
        Some(n) => n.min(BOARD_READ_MOST),
    }
}

/// What a `board.search` or `board.tasks` gives: `limit`, or
/// [`BOARD_LIST_DEFAULT`] when it names none (or 0); never past
/// [`BOARD_READ_MOST`].
pub fn list_limit(asked: Option<u32>) -> u32 {
    match asked {
        None | Some(0) => BOARD_LIST_DEFAULT,
        Some(n) => n.min(BOARD_READ_MOST),
    }
}

/// A walk along `project, seq` or `channel, parent, seq` or `parent, seq`:
/// chunks in seq order from a cursor, each message tested, until `limit`
/// match, the rows run out, or [`SCAN_MOST`] were looked at. `upto` holds
/// a walk to newer messages below that seq.
#[allow(clippy::too_many_arguments)]
fn walk(conn: &Connection, cond: &str, params: &[Sql], newer: bool, from: Option<u64>, upto: Option<u64>, matcher: &Matcher, limit: usize) -> R<(Vec<BoardPost>, bool, Option<u64>)> {
    let (found, more, cursor, _) = walk_within(conn, cond, params, newer, from, upto, matcher, limit, SCAN_MOST)?;
    Ok((found, more, cursor))
}

/// [`walk`] within `scan_most` messages looked at (one chunk at least),
/// and how many it looked at.
#[allow(clippy::too_many_arguments)]
fn walk_within(conn: &Connection, cond: &str, params: &[Sql], newer: bool, from: Option<u64>, upto: Option<u64>, matcher: &Matcher, limit: usize, scan_most: usize) -> R<(Vec<BoardPost>, bool, Option<u64>, usize)> {
    let (op, order) = if newer { (">", "ASC") } else { ("<", "DESC") };
    let mut cursor: Option<u64> = from;
    let mut found: Vec<BoardPost> = Vec::new();
    let mut looked = 0usize;
    let mut roots = Roots::default();
    loop {
        let mut all = params.to_vec();
        let mut c = format!("gone = 0 AND {cond}");
        if let Some(at) = cursor {
            c.push_str(&format!(" AND seq {op} ?"));
            all.push(Sql::Integer(at as i64));
        }
        if let Some(below) = upto {
            c.push_str(" AND seq < ?");
            all.push(Sql::Integer(below as i64));
        }
        let sql = format!("SELECT body FROM {} WHERE {c} ORDER BY seq {order} LIMIT {CHUNK}", schema::table(RowKind::BoardPost));
        let mut stmt = conn.prepare_cached(&sql)?;
        let mut rows = stmt.query(params_from_iter(all.iter()))?;
        let mut got = 0usize;
        while let Some(row) = rows.next()? {
            let body: String = row.get(0)?;
            let post: BoardPost = serde_json::from_str(&body)?;
            got += 1;
            looked += 1;
            cursor = Some(post.seq);
            let root = if matcher.needs_root() { roots.of(conn, &post)? } else { None };
            if matcher.matches(&post, root.as_ref()) {
                found.push(post);
                if found.len() > limit {
                    let more = true;
                    found.truncate(limit);
                    let last = found.last().map(|p| p.seq);
                    return Ok((found, more, last, looked));
                }
            }
        }
        if got < CHUNK {
            return Ok((found, false, cursor, looked));
        }
        if looked >= scan_most {
            // Stopped looking: more may match past here.
            return Ok((found, true, cursor, looked));
        }
    }
}

/// Messages a label index walk finds: those with the label themselves, and
/// the replies of roots that have it, in seq order after or before a seq
/// (and below `upto`, reading newer).
///
/// Each of those queries (a source) keeps a cursor of its own and reads
/// `LIMIT take + 1` seqs from it: a source with no row past its `take`th has
/// given all it holds and is done; one with more stays open at its `take`th
/// row. `edge` is the nearest cursor of a source still open: every seq up to
/// it, from every source, has been given, so those are looked at in seq
/// order and the rest wait. Only the sources whose cursor *is* the edge are
/// read again, each from its own cursor with its `take` doubled (up to
/// [`CHUNK`], or the first `take` when that is more); the others already gave
/// all they hold up to their cursor, past the edge. So the edge moves on every
/// round, at least one seq is looked at in each, and the scan budget, not
/// `limit`, bounds the walk: it stops when `limit` match (with `more`), every
/// source is done, or [`SCAN_MOST`] seqs were looked at (with `more` and
/// the cursor at the edge, every seq up to it looked at). The cursor never
/// passes a seq any source has yet to give.
///
/// Only the first [`LABEL_ROOTS`] labelled roots have their replies
/// followed (P2-3, deferred): bounding that here would mean one query over
/// every labelled root's replies at once, which no index orders by seq; the
/// clean fix is label rows written for replies when they are posted.
#[allow(clippy::too_many_arguments)]
fn by_label(conn: &Connection, project: &ProjectId, label: &LabelMatch, newer: bool, from: Option<u64>, upto: Option<u64>, matcher: &Matcher, limit: usize) -> R<(Vec<BoardPost>, bool, Option<u64>)> {
    let walked = label_walk(conn, project, label, newer, from, upto, matcher, limit, SCAN_MOST)?;
    Ok((walked.posts, walked.more, walked.cursor))
}

/// What one label walk gave, and what it spent.
struct LabelWalk {
    posts: Vec<BoardPost>,
    more: bool,
    cursor: Option<u64>,
    /// Seq queries read, every source's.
    #[cfg_attr(not(test), allow(dead_code))]
    queries: usize,
    /// Seqs looked at.
    #[cfg_attr(not(test), allow(dead_code))]
    looked: usize,
}

/// [`by_label`] with its scan budget given.
#[allow(clippy::too_many_arguments)]
fn label_walk(conn: &Connection, project: &ProjectId, label: &LabelMatch, newer: bool, from: Option<u64>, upto: Option<u64>, matcher: &Matcher, limit: usize, scan_most: usize) -> R<LabelWalk> {
    struct Source {
        table: &'static str,
        cond: String,
        params: Vec<Sql>,
        at: Option<u64>,
        take: usize,
        open: bool,
    }
    let table = schema::table(RowKind::BoardLabel);
    let mut cond = String::from("gone = 0 AND project = ? AND key = ?");
    let mut params = vec![Sql::Text(project.to_string()), Sql::Text(label.key.clone())];
    if !label.values.is_empty() {
        cond.push_str(&format!(" AND value IN ({})", vec!["?"; label.values.len()].join(", ")));
        params.extend(label.values.iter().map(|v| Sql::Text(v.clone())));
    }
    // Roots that carry it: their replies match too.
    let sql = format!("SELECT post FROM {table} WHERE {cond} AND post = root LIMIT 2000");
    let mut stmt = conn.prepare_cached(&sql)?;
    let roots: Vec<String> = stmt.query_map(params_from_iter(params.iter()), |row| row.get(0))?.collect::<Result<_, _>>()?;
    let (op, order) = if newer { (">", "ASC") } else { ("<", "DESC") };
    let posts_table = schema::table(RowKind::BoardPost);
    let take = (limit + 1) * 4;
    let take_most = take.max(CHUNK);
    let mut sources = vec![Source { table, cond, params, at: from, take, open: true }];
    sources.extend(roots.into_iter().take(LABEL_ROOTS).map(|root| Source { table: posts_table, cond: "gone = 0 AND parent = ?".into(), params: vec![Sql::Text(root)], at: from, take, open: true }));
    let mut pending: BTreeSet<u64> = BTreeSet::new();
    let mut found = Vec::new();
    let mut roots_seen = Roots::default();
    let mut cursor = from;
    let mut looked = 0usize;
    let mut queries = 0usize;
    // The sources read this round: all of them first, then those at the edge.
    let mut edge: Option<u64> = None;
    let mut first = true;
    loop {
        for src in sources.iter_mut().filter(|s| s.open && (first || s.at == edge)) {
            if !first {
                src.take = (src.take * 2).min(take_most);
            }
            let mut c = src.cond.clone();
            let mut p = src.params.clone();
            if let Some(at) = src.at {
                c.push_str(&format!(" AND seq {op} ?"));
                p.push(Sql::Integer(at as i64));
            }
            if let Some(below) = upto {
                c.push_str(" AND seq < ?");
                p.push(Sql::Integer(below as i64));
            }
            // One row past `take` tells "exactly `take`" from "more".
            let sql = format!("SELECT seq FROM {} WHERE {c} ORDER BY seq {order} LIMIT {}", src.table, src.take + 1);
            let mut stmt = conn.prepare_cached(&sql)?;
            let mut got: Vec<u64> = stmt.query_map(params_from_iter(p.iter()), |row| row.get::<_, i64>(0))?.map(|seq| seq.map(|s| s as u64)).collect::<Result<_, _>>()?;
            queries += 1;
            if got.len() > src.take {
                got.truncate(src.take);
                src.at = got.last().copied();
            } else {
                src.open = false;
            }
            pending.extend(got);
        }
        first = false;
        // Past the nearest cursor of a source still open, that source may
        // hold seqs it has yet to give.
        edge = sources.iter().filter(|s| s.open).filter_map(|s| s.at).reduce(|a, b| if newer { a.min(b) } else { a.max(b) });
        while let Some(seq) = (if newer { pending.first() } else { pending.last() }).copied() {
            if edge.is_some_and(|at| if newer { seq > at } else { seq < at }) {
                break;
            }
            pending.remove(&seq);
            looked += 1;
            let Some(post) = post_at(conn, project, seq)? else { continue };
            cursor = Some(seq);
            let root = roots_seen.of(conn, &post)?;
            if matcher.matches(&post, root.as_ref()) {
                found.push(post);
                if found.len() > limit {
                    found.truncate(limit);
                    let last = found.last().map(|p| p.seq);
                    return Ok(LabelWalk { posts: found, more: true, cursor: last, queries, looked });
                }
            }
        }
        let Some(at) = edge else {
            return Ok(LabelWalk { posts: found, more: false, cursor, queries, looked });
        };
        if looked >= scan_most {
            // Stopped looking: every seq up to `edge` was looked at.
            return Ok(LabelWalk { posts: found, more: true, cursor: Some(at), queries, looked });
        }
    }
}

/// The furthest a read bounded by `before` can have reached: the seq just
/// below it, never past the board's `head`. A cursor past the head would
/// skip the messages posted up to it.
fn newest_below(before: u64, head: u64) -> u64 {
    before.saturating_sub(1).min(head)
}

/// A board read: a channel's thread summaries, one thread, or a stream.
///
/// **What `before` holds back.** It bounds which messages are given, by
/// seq, in every shape (here, [`read_thread_latest`] and [`read_threads`]):
/// no message at or past it is, but for the root of a thread asked for by
/// seq, which always comes, even when `before` is at or below it (only
/// [`read_threads`] on `after` leaves out a thread with nothing in range).
/// It is not a snapshot of the board as it was then. A message is given as
/// its row is now, with what was written on it since: an edited body,
/// labels and reactions, a root's `replies` and `last_reply_seq`, and a
/// task's state, claim, `blocked`, `result` and `reason`. A label filter
/// matches the labels of now too, and a thread's `lease` and `schedules`
/// are the live ones.
///
/// Those fields can't be put back from what is kept: the reducer writes the
/// row and its label rows over in place, an event names neither a task's
/// result nor a label's old value (and old events are compacted), and a
/// command is kept as a hash. So a reader who must not see a later verdict
/// (a blind review) is safe from later messages, not from one written on a
/// message it may read, such as a task's result.
pub(crate) fn read(conn: &Connection, q: &BoardQuery) -> R<BoardView> {
    let head = head(conn, &q.project)?;
    let limit = q.limit as usize;
    // `after` reads oldest first; with `before` too, only the seqs between
    // them. Here an empty or inverted interval (`after + 1 >= before`) is
    // an empty page; the hub refuses `after >= before` before it gets here.
    let newer = q.after.is_some();
    let from = q.after.or(q.before);
    let upto = if newer { q.before } else { None };
    let mut view = BoardView {
        project: q.project.clone(),
        head,
        shape: "stream",
        channel: None,
        root: None,
        threads: Vec::new(),
        posts: Vec::new(),
        more: false,
        remaining: None,
        latest_only: false,
        lease: None,
        schedules: Vec::new(),
        cursor: q.after.unwrap_or(0),
        upto,
        back: None,
        missing: Vec::new(),
        unchanged: Vec::new(),
        deferred: Vec::new(),
    };
    if let Some(seq) = q.thread {
        let root = thread_root(conn, &q.project, seq)?;
        view.shape = "thread";
        view.channel = ctx::get::<BoardChannel>(conn, root.channel.as_str())?;
        let mut matcher = q.matcher.clone();
        matcher.scope = BoardScope::All;
        // Read on (`after`, or from its start) oldest first; read back
        // (`before` alone) newest first.
        let forward = newer || from.is_none();
        let (posts, more, cursor) = walk(conn, "parent = ?", &[Sql::Text(root.id.to_string())], forward, from, upto, &matcher, limit)?;
        let mut posts = posts;
        if !forward {
            posts.reverse();
            view.back = cursor.filter(|_| more);
        }
        view.posts = posts;
        view.more = more;
        // Read back, the walk's cursor is the oldest reply it looked at
        // (`back`): the newest reached is the last reply given or, with
        // none given, the seq just below `before`.
        let reached = match q.before.filter(|_| !forward) {
            Some(before) => view.posts.last().map_or(newest_below(before, head), |p| p.seq),
            None => cursor.unwrap_or(root.seq),
        };
        view.cursor = reached.max(root.seq);
        // Every reply, `reply_to` or not, is under the root (`parent`):
        // what a page left for the next is counted the same way.
        if forward && more && matcher.filters_none() {
            view.remaining = Some(replies_past(conn, &root, view.cursor, upto)?);
        }
        view.lease = root.task.as_ref().and_then(|t| t.claim.clone());
        view.schedules = ctx::list::<BoardSchedule>(conn, "project = ? AND state = 'live'", &[Sql::Text(q.project.to_string())])?
            .into_iter()
            .filter(|s| s.thread_seq == Some(root.seq))
            .collect();
        view.root = Some(root);
        return Ok(view);
    }
    // A channel named by its id is read as that channel, never as a
    // literal path; an id that names no channel here is refused.
    let scope = resolve_scope(conn, &q.project, q.scope.clone(), None)?;
    if let BoardScope::Channel(path) = &scope {
        let Some(channel) = channel_at(conn, &q.project, path)? else {
            return ctx::no(Rejected::board(BoardReason::NotFound, format!("#{path} has no messages yet"), vec![format!("pill board read {path} --wait 10m"), "pill board channels".into()]));
        };
        view.shape = "threads";
        let mut matcher = q.matcher.clone();
        matcher.scope = BoardScope::All;
        if newer {
            // Read on after a seq: every thread with a message after it, a
            // new root or a reply to an old one, in the order they moved.
            let (msgs, scanned_more, scanned_to) = walk(conn, "channel = ?", &[Sql::Text(channel.id.to_string())], true, from, upto, &Matcher::everything(), (limit * 8).clamp(64, 2_000))?;
            let mut seen: BTreeSet<BoardPostId> = BTreeSet::new();
            let mut more = scanned_more;
            let mut cursor = scanned_to.unwrap_or(0);
            let scanned = msgs.len();
            for (at, msg) in msgs.into_iter().enumerate() {
                let root = match &msg.parent {
                    Some(parent) => ctx::need::<BoardPost>(conn, parent.as_str())?,
                    None => msg.clone(),
                };
                if !seen.insert(root.id.clone()) || !matcher.matches(&root, None) {
                    continue;
                }
                let last = summary_last(conn, &q.project, &root, q.after, q.before)?;
                view.threads.push(ThreadSummary { replies: root.replies, last, root, moved: Some(msg.seq) });
                if view.threads.len() >= limit {
                    // Read on from the message that filled the page, never
                    // past it; `more` only when messages lie beyond it.
                    more = scanned_more || at + 1 < scanned;
                    cursor = msg.seq;
                    break;
                }
            }
            view.more = more;
            view.cursor = cursor.max(q.after.unwrap_or(0));
            view.channel = Some(channel);
            return Ok(view);
        }
        let (mut roots, more, cursor) = walk(conn, "channel = ? AND parent IS NULL", &[Sql::Text(channel.id.to_string())], newer, from, upto, &matcher, limit)?;
        if !newer {
            roots.reverse();
            view.back = cursor.filter(|_| more);
        }
        for root in roots {
            let last = summary_last(conn, &q.project, &root, None, q.before)?;
            view.threads.push(ThreadSummary { replies: root.replies, last, root, moved: None });
        }
        view.more = more;
        // Read on from the newest message the page covers. Read back from a
        // seq, that is below it: a reply at or past `before` was not given,
        // so reading on from the cursor must still give it, as it must a
        // message yet to be posted when `before` is past the board's head.
        view.cursor = match q.before {
            Some(before) => {
                let tip = view.threads.iter().map(|t| t.root.seq.max(t.last.as_ref().map_or(0, |p| p.seq))).max();
                tip.or(cursor).unwrap_or(0).min(newest_below(before, head))
            }
            None => view.threads.iter().map(|t| t.root.seq.max(t.root.last_reply_seq.unwrap_or(0))).max().or(cursor).unwrap_or(0),
        };
        view.channel = Some(channel);
        return Ok(view);
    }
    // A subtree or the whole board, message by message.
    let (mut posts, more, cursor) = match q.matcher.labels.first() {
        Some(first) if !first.values.is_empty() => by_label(conn, &q.project, first, newer, from, upto, &q.matcher, limit)?,
        _ => walk(conn, "project = ?", &[Sql::Text(q.project.to_string())], newer, from, upto, &q.matcher, limit)?,
    };
    if !newer {
        posts.reverse();
        view.back = cursor.filter(|_| more);
    }
    // Read back with no match, everything up to `before` (or the head) was
    // passed over, and nothing at or past `before` was looked at.
    let below = q.before.map_or(head, |before| newest_below(before, head));
    view.cursor = if newer { cursor.unwrap_or(0).max(q.after.unwrap_or(0)) } else { posts.last().map_or(below, |p| p.seq) };
    view.posts = posts;
    view.more = more;
    Ok(view)
}

/// The newest reply a channel's summary of a thread shows: strictly between
/// `after` and `before` when they are given, none when no reply is. The
/// thread's newest reply is read by its seq when it is within them; only
/// one outside them is looked past, along the `parent, seq` index.
fn summary_last(conn: &Connection, project: &ProjectId, root: &BoardPost, after: Option<u64>, before: Option<u64>) -> R<Option<BoardPost>> {
    let Some(newest) = root.last_reply_seq else { return Ok(None) };
    if after.is_none_or(|after| newest > after) && before.is_none_or(|before| newest < before) {
        return post_at(conn, project, newest);
    }
    let mut cond = String::from("gone = 0 AND parent = ?");
    let mut params = vec![Sql::Text(root.id.to_string())];
    if let Some(after) = after {
        cond.push_str(" AND seq > ?");
        params.push(Sql::Integer(after as i64));
    }
    if let Some(before) = before {
        cond.push_str(" AND seq < ?");
        params.push(Sql::Integer(before as i64));
    }
    let sql = format!("SELECT body FROM {} WHERE {cond} ORDER BY seq DESC LIMIT 1", schema::table(RowKind::BoardPost));
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(params_from_iter(params.iter()))?;
    let Some(row) = rows.next()? else { return Ok(None) };
    let body: String = row.get(0)?;
    Ok(Some(serde_json::from_str(&body)?))
}

/// How many replies of a thread are past `after` (below `before`, when
/// given), counted along the `parent, seq` index as [`walk`] reads them.
fn replies_past(conn: &Connection, root: &BoardPost, after: u64, before: Option<u64>) -> R<u64> {
    let mut params = vec![Sql::Text(root.id.to_string()), Sql::Integer(after as i64)];
    let mut cond = String::from("gone = 0 AND parent = ? AND seq > ?");
    if let Some(before) = before {
        cond.push_str(" AND seq < ?");
        params.push(Sql::Integer(before as i64));
    }
    let sql = format!("SELECT COUNT(*) FROM {} WHERE {cond}", schema::table(RowKind::BoardPost));
    let count: i64 = conn.prepare_cached(&sql)?.query_row(params_from_iter(params.iter()), |row| row.get(0))?;
    Ok(count.max(0) as u64)
}

/// The refusal of a read of `#seq` that no message of the board has. The
/// hub refuses one the caller may not read in the same words
/// (`hub::board::not_on_board`).
fn not_on_board(seq: u64) -> Rejected {
    Rejected::board(BoardReason::NotFound, format!("#{seq} is not on this board"), vec!["pill board read --all".into()])
}

/// The root of the thread a seq is in, refused when no message has it.
fn thread_root(conn: &Connection, project: &ProjectId, seq: u64) -> R<BoardPost> {
    let Some(post) = post_at(conn, project, seq)? else {
        return ctx::no(not_on_board(seq));
    };
    match &post.parent {
        Some(parent) => ctx::need::<BoardPost>(conn, parent.as_str()),
        None => Ok(post),
    }
}

/// The newest reply of a thread that matches, strictly between `after` and
/// `before` when they are given, and whether an older one matches too.
fn newest_reply(conn: &Connection, root: &BoardPost, matcher: &Matcher, after: Option<u64>, before: Option<u64>) -> R<(Option<BoardPost>, bool)> {
    let (found, more, _) = newest_reply_within(conn, root, matcher, after, before, SCAN_MOST)?;
    Ok((found, more))
}

/// [`newest_reply`] within `scan_most` replies looked at, and how many it
/// looked at. No reply and `more` is a scan stopped short: an older one may
/// match yet.
fn newest_reply_within(conn: &Connection, root: &BoardPost, matcher: &Matcher, after: Option<u64>, before: Option<u64>, scan_most: usize) -> R<(Option<BoardPost>, bool, usize)> {
    let mut cond = String::from("parent = ?");
    let mut params = vec![Sql::Text(root.id.to_string())];
    if let Some(after) = after {
        cond.push_str(" AND seq > ?");
        params.push(Sql::Integer(after as i64));
    }
    let (mut found, more, _, looked) = walk_within(conn, &cond, &params, false, before, None, matcher, 1, scan_most)?;
    Ok((found.pop(), more, looked))
}

/// One thread with only its newest matching reply (`latest_only`): its
/// root (always), that reply (strictly between `after` and `before` when
/// given), and `more` when an older one matches too. Its lease and
/// schedules as a whole thread's read gives them. `q.thread` names the
/// thread.
pub(crate) fn read_thread_latest(conn: &Connection, q: &BoardQuery) -> R<BoardView> {
    let Some(seq) = q.thread else { return read(conn, q) };
    let root = thread_root(conn, &q.project, seq)?;
    let mut matcher = q.matcher.clone();
    matcher.scope = BoardScope::All;
    let head = head(conn, &q.project)?;
    let (reply, more) = newest_reply(conn, &root, &matcher, q.after, q.before)?;
    // Read on after the newest seq looked at: the reply given, or, with no
    // `before`, the thread's newest message (every one up to it was looked
    // at); never behind `after` nor the root.
    let reached = match (&reply, q.before) {
        (_, None) => root.last_reply_seq.unwrap_or(root.seq),
        (Some(reply), Some(_)) => reply.seq,
        (None, Some(before)) => newest_below(before, head),
    };
    let schedules = ctx::list::<BoardSchedule>(conn, "project = ? AND state = 'live'", &[Sql::Text(q.project.to_string())])?.into_iter().filter(|s| s.thread_seq == Some(root.seq)).collect();
    Ok(BoardView {
        project: q.project.clone(),
        head,
        shape: "thread",
        channel: ctx::get::<BoardChannel>(conn, root.channel.as_str())?,
        lease: root.task.as_ref().and_then(|t| t.claim.clone()),
        schedules,
        threads: Vec::new(),
        posts: reply.into_iter().collect(),
        more,
        remaining: None,
        latest_only: true,
        cursor: reached.max(root.seq).max(q.after.unwrap_or(0)),
        upto: None,
        back: None,
        missing: Vec::new(),
        unchanged: Vec::new(),
        deferred: Vec::new(),
        root: Some(root),
    })
}

/// A read of several threads at once (`threads`), each by any seq in it,
/// in the order asked, each once. Each is a summary: its root (wherever
/// `before` is), reply count and newest matching reply (`last`, below
/// `before` when given). A seq that names no message, or a thread `gate`
/// keeps from the caller, is in `missing` alike, so a read never tells a
/// hidden thread from none.
///
/// On `after` a seq, only the threads with a match strictly between
/// `after` and `before` come, `moved` their newest such message; the rest
/// asked are `unchanged`.
///
/// The whole read looks at most [`SCAN_MOST`] replies (and a chunk), not
/// that many a thread. Once that is spent, the threads not yet read are
/// `deferred`, in the order asked, for the next page; so is a thread whose
/// scan the budget stopped short without a match, unless it had the whole
/// budget to itself (the first one read), which says what a one-thread
/// read says. A page so always reads at least one thread, and a caller
/// reading on with the deferred seqs reads them all.
pub(crate) fn read_threads(conn: &Connection, project: &ProjectId, seqs: &[u64], matcher: &Matcher, after: Option<u64>, before: Option<u64>, gate: &ReadGate) -> R<BoardView> {
    let mut matcher = matcher.clone();
    matcher.scope = BoardScope::All;
    let mut view = BoardView {
        project: project.clone(),
        head: head(conn, project)?,
        shape: "threads",
        channel: None,
        root: None,
        threads: Vec::new(),
        posts: Vec::new(),
        more: false,
        remaining: None,
        latest_only: false,
        lease: None,
        schedules: Vec::new(),
        cursor: after.unwrap_or(0),
        upto: None,
        back: None,
        missing: Vec::new(),
        unchanged: Vec::new(),
        deferred: Vec::new(),
    };
    let mut seen: BTreeSet<u64> = BTreeSet::new();
    let mut budget = SCAN_MOST;
    for &seq in seqs {
        let root = match post_at(conn, project, seq)? {
            Some(post) => match &post.parent {
                Some(parent) => ctx::get::<BoardPost>(conn, parent.as_str())?,
                None => Some(post),
            },
            None => None,
        };
        let Some(root) = root.filter(|root| gate.allows(&root.path)) else {
            view.missing.push(seq);
            continue;
        };
        if !seen.insert(root.seq) {
            continue;
        }
        if budget == 0 {
            view.deferred.push(root.seq);
            continue;
        }
        let whole = budget == SCAN_MOST;
        let (last, more, looked) = newest_reply_within(conn, &root, &matcher, after, before, budget)?;
        budget = budget.saturating_sub(looked);
        if last.is_none() && more && !whole {
            // Stopped short of a match on what was left of the budget:
            // the next page reads it first, with the whole budget.
            view.deferred.push(root.seq);
            budget = 0;
            continue;
        }
        let in_range = |seq: u64| after.is_none_or(|after| seq > after) && before.is_none_or(|before| seq < before);
        // Every message of the thread up to its newest was looked at: no
        // `before` reads on from there.
        if before.is_none() {
            view.cursor = view.cursor.max(root.last_reply_seq.unwrap_or(root.seq).max(root.seq));
        }
        if after.is_some() {
            let root_moved = in_range(root.seq) && matcher.matches(&root, None);
            let moved = last.as_ref().map(|p| p.seq).or(root_moved.then_some(root.seq));
            let Some(moved) = moved else {
                view.unchanged.push(root.seq);
                continue;
            };
            view.cursor = view.cursor.max(moved);
            view.threads.push(ThreadSummary { replies: root.replies, last, root, moved: Some(moved) });
        } else {
            view.threads.push(ThreadSummary { replies: root.replies, last, root, moved: None });
        }
    }
    view.more = !view.deferred.is_empty();
    Ok(view)
}

/// What a channel read says to run next. A bounded read with more pages
/// on within its bound.
pub fn next_of(view: &BoardView, scope: &BoardScope) -> Vec<String> {
    let bounded = view.upto.filter(|_| view.more).map(|upto| format!(" --before {upto}"));
    match view.shape {
        // A thread with more to page through reads on (or back) at once;
        // only one read to its end waits for what is yet to come.
        "thread" => match &view.root {
            Some(root) => match (view.more && !view.latest_only, view.back) {
                (true, Some(back)) => vec![format!("pill board read {} --before {back}", root.seq)],
                (true, None) => vec![format!("pill board read {} --after {}{}", root.seq, view.cursor, bounded.unwrap_or_default())],
                // Read to its end, read back to its root, or only its
                // newest reply (the hub adds `--before` it for the older
                // ones): wait for what comes, past the thread's newest
                // message, never past a seq a read back or `latest_only`
                // left behind (that would give what is there at once, not
                // wait). A bounded read on (`after` and `before`, `upto`)
                // read only to its bound: it reads on from its cursor, so
                // the replies at and past `before` are never skipped.
                (false, _) => {
                    let after = match view.upto {
                        Some(_) => view.cursor,
                        None => view.cursor.max(root.last_reply_seq.unwrap_or(root.seq)),
                    };
                    vec![format!("pill board read {} --after {after} --wait 10m", root.seq)]
                }
            },
            None => Vec::new(),
        },
        _ => {
            let at = match scope {
                BoardScope::All => "--all".to_owned(),
                other => other.to_string(),
            };
            if let Some(upto) = bounded {
                return vec![format!("pill board read {at} --after {}{upto}", view.cursor)];
            }
            let mut out = vec![format!("pill board read {at} --after {}", view.cursor)];
            if view.more {
                if let Some(first) = view.back.or_else(|| view.posts.first().map(|p| p.seq)).or_else(|| view.threads.first().map(|t| t.root.seq)) {
                    out.push(format!("pill board read {at} --before {first}"));
                }
            }
            out
        }
    }
}

/// A read's filter as the `pill board read` flags that say it again
/// (`--by`, `--label`, `--text`, `--re`, `--mentions`), each word as a
/// shell reads it back: what `next` says to run reads no wider than the
/// read it follows. Empty when the read filters nothing.
pub fn filter_flags(filter: &BoardFilter) -> String {
    // As it is when only letters, digits and `._/:=@%+,-` (never a `~` a
    // shell would take for a home folder, nor a leading `=` zsh would take
    // for a command's path); else in single quotes.
    let word = |arg: &str| {
        let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/' | ':' | '=' | '@' | '%' | '+' | ',' | '-');
        if !arg.is_empty() && !arg.starts_with('=') && arg.chars().all(plain) {
            arg.to_owned()
        } else {
            format!("'{}'", arg.replace('\'', "'\\''"))
        }
    };
    let mut out = String::new();
    for by in &filter.by {
        out.push_str(&format!(" --by {}", word(by)));
    }
    for label in &filter.labels {
        out.push_str(&format!(" --label {}", word(label)));
    }
    if let Some(text) = &filter.text {
        out.push_str(&format!(" --text {}", word(text)));
    }
    if let Some(re) = filter.re {
        out.push_str(&format!(" --re {re}"));
    }
    if let Some(mentions) = &filter.mentions {
        out.push_str(&format!(" --mentions {}", word(mentions)));
    }
    out
}

/// A board's channels, by path. Archived ones only when asked.
pub(crate) fn channels(conn: &Connection, project: &ProjectId, archived: bool) -> R<Vec<BoardChannel>> {
    let sql = format!("SELECT body FROM {} WHERE gone = 0 AND project = ? ORDER BY path", schema::table(RowKind::BoardChannel));
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut found = stmt.query([project.as_str()])?;
    let mut out = Vec::new();
    while let Some(row) = found.next()? {
        let body: String = row.get(0)?;
        let channel: BoardChannel = serde_json::from_str(&body)?;
        if archived || !channel.archived {
            out.push(channel);
        }
    }
    Ok(out)
}

/// How many messages of a channel are newer than a seq: counted along the
/// index, at most [`BOARD_UNREAD_MOST`] + 1.
pub(crate) fn unread(conn: &Connection, channel: &BoardChannelId, after: u64) -> R<u32> {
    let sql = format!(
        "SELECT COUNT(*) FROM (SELECT 1 FROM {} WHERE channel = ? AND seq > ? AND gone = 0 LIMIT {})",
        schema::table(RowKind::BoardPost),
        BOARD_UNREAD_MOST + 1
    );
    let n: i64 = conn.prepare_cached(&sql)?.query_row(rusqlite::params![channel.as_str(), after as i64], |row| row.get(0))?;
    Ok(n as u32)
}

pub(crate) fn read_row(conn: &Connection, reader: &Actor, project: &ProjectId) -> R<Option<BoardRead>> {
    ctx::get(conn, &board_read_key(reader, project))
}

/// Words as [`search`] asks the board's index for them: each whole, all of
/// them wanted.
fn whole_words(words: &str) -> Option<String> {
    let terms: Vec<String> = words
        .split_whitespace()
        .map(|w| w.replace('"', ""))
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{}\"", w.to_lowercase()))
        .collect();
    (!terms.is_empty()).then(|| terms.join(" "))
}

/// What reads the messages of a scope that `query` matches, newest first,
/// each as its id and seq, and its parameters.
///
/// `CROSS JOIN` is what keeps SQLite from turning the join round: it has no
/// statistics here, and takes `board_fts_project` for the shorter way in
/// (from the second page on, `before`, if not on the first), then runs the
/// whole `MATCH` again for each message of the project: many seconds on a
/// large board. `+` keeps SQLite from reading that index for each match
/// instead. The words are matched once, and each match's row read by its key.
pub(crate) fn matched_read(query: String, project: &ProjectId, within: &BoardScope, before: Option<u64>, limit: u32) -> (String, Vec<Sql>) {
    let mut cond = String::from("board_post_fts MATCH ? AND +m.project = ?");
    let mut values = vec![Sql::Text(query), Sql::Text(project.to_string())];
    match within {
        BoardScope::All => {}
        BoardScope::Channel(path) => {
            cond.push_str(" AND m.path = ?");
            values.push(Sql::Text(path.clone()));
        }
        BoardScope::Subtree(base) => {
            let under = format!("{base}/");
            cond.push_str(" AND (m.path = ? OR substr(m.path, 1, ?) = ?)");
            values.push(Sql::Text(base.clone()));
            values.push(Sql::Integer(under.chars().count() as i64));
            values.push(Sql::Text(under));
        }
    }
    if let Some(before) = before {
        cond.push_str(" AND +m.seq < ?");
        values.push(Sql::Integer(before as i64));
    }
    let sql = format!("SELECT m.post, m.seq FROM board_post_fts f CROSS JOIN board_fts m ON m.fts = f.rowid WHERE {cond} ORDER BY m.seq DESC LIMIT {limit}");
    (sql, values)
}

/// What [`search`] reads, and its parameters: nothing for no words.
pub(crate) fn search_read(project: &ProjectId, words: &str, within: &BoardScope, before: Option<u64>, limit: u32) -> Option<(String, Vec<Sql>)> {
    Some(matched_read(whole_words(words)?, project, within, before, read_limit(Some(limit))))
}

/// Search: words in bodies and labels, newest first. The scope is part of
/// the query, so hits outside it never crowd out the ones inside before
/// the limit; `before` pages on from the last seq a page gave.
pub(crate) fn search(conn: &Connection, project: &ProjectId, words: &str, within: &BoardScope, before: Option<u64>, limit: u32) -> R<Vec<BoardPost>> {
    let Some((sql, params)) = search_read(project, words, within, before, limit) else {
        return ctx::invalid("search for at least one word");
    };
    let mut stmt = conn.prepare_cached(&sql)?;
    let hits: Vec<String> = stmt.query_map(params_from_iter(params.iter()), |row| row.get(0))?.collect::<Result<_, _>>()?;
    let mut out = Vec::new();
    for post in hits {
        if let Some(found) = ctx::get::<BoardPost>(conn, &post)? {
            out.push(found);
        }
    }
    Ok(out)
}

/// The ready tasks of a scope, oldest first: read along the
/// `project, task_state, seq` index (and only the scope's channels when it
/// names some), at most [`READY_MOST`].
pub(crate) fn ready_tasks(conn: &Connection, project: &ProjectId, scope: &BoardScope) -> R<Vec<BoardPost>> {
    let mut cond = String::from("project = ? AND task_state = 'ready'");
    let mut params = vec![Sql::Text(project.to_string())];
    if !matches!(scope, BoardScope::All) {
        let ids: Vec<String> = channels(conn, project, true)?.into_iter().filter(|c| scope.covers(&c.path)).map(|c| c.id.to_string()).collect();
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        cond.push_str(&format!(" AND channel IN ({})", vec!["?"; ids.len()].join(", ")));
        params.extend(ids.into_iter().map(Sql::Text));
    }
    let sql = format!("SELECT body FROM {} WHERE gone = 0 AND {cond} ORDER BY seq LIMIT {READY_MOST}", schema::table(RowKind::BoardPost));
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(params_from_iter(params.iter()))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let body: String = row.get(0)?;
        out.push(serde_json::from_str(&body)?);
    }
    Ok(out)
}

/// The most ready tasks one claim looks through.
pub const READY_MOST: usize = 2_000;

/// Tasks, oldest first, by state.
pub(crate) fn tasks(conn: &Connection, project: &ProjectId, scope: &BoardScope, states: &[TaskState], matcher: &Matcher, limit: u32) -> R<Vec<BoardPost>> {
    let mut out = Vec::new();
    let limit = read_limit(Some(limit)) as usize;
    let states: Vec<TaskState> = if states.is_empty() {
        vec![TaskState::Waiting, TaskState::Ready, TaskState::Claimed, TaskState::Blocked, TaskState::Completed, TaskState::Failed, TaskState::Canceled]
    } else {
        states.to_vec()
    };
    for state in states {
        let found = posts_where(conn, "project = ? AND task_state = ?", &[Sql::Text(project.to_string()), Sql::Text(state.as_str().into())])?;
        for post in found {
            if scope.covers(&post.path) && matcher.matches(&post, None) {
                out.push(post);
            }
        }
    }
    out.sort_by_key(|p| p.seq);
    out.truncate(limit);
    Ok(out)
}

/// A live lease, with its task.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Lease {
    pub seq: u64,
    pub path: String,
    pub title: String,
    pub holder: ThreadId,
    pub handle: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hue: Option<u8>,
    pub epoch: u32,
    pub at: Millis,
    pub until: Millis,
    pub renewals: u32,
    pub lease: u32,
}

pub(crate) fn leases(conn: &Connection, project: &ProjectId, holder: Option<&ThreadId>, now: Millis) -> R<Vec<Lease>> {
    let claims: Vec<BoardClaim> = match holder {
        Some(h) => ctx::list(conn, "holder = ? AND state = 'live'", &[Sql::Text(h.to_string())])?,
        None => ctx::list(conn, "state = 'live' AND project = ?", &[Sql::Text(project.to_string())])?,
    };
    let mut out = Vec::new();
    for claim in claims.into_iter().filter(|c| c.project == *project && c.until > now) {
        let Some(task) = ctx::get::<BoardPost>(conn, claim.task.as_str())? else { continue };
        let holder_row = ctx::get::<Thread>(conn, claim.holder.as_str())?;
        let lease = task.task.as_ref().map(|t| t.lease_default).unwrap_or(BOARD_LEASE_DEFAULT);
        out.push(Lease {
            seq: task.seq,
            path: task.path.clone(),
            title: title_of(&task),
            handle: holder_row.as_ref().map(|t| t.handle.clone()).unwrap_or_default(),
            hue: holder_row.as_ref().map(|t| t.hue),
            holder: claim.holder,
            epoch: claim.epoch,
            at: claim.at,
            until: claim.until,
            renewals: claim.renewals,
            lease,
        });
    }
    out.sort_by_key(|l| l.until);
    Ok(out)
}

pub(crate) fn schedules(conn: &Connection, project: &ProjectId, by: Option<&ThreadId>) -> R<Vec<BoardSchedule>> {
    let mut out: Vec<BoardSchedule> = ctx::list(conn, "project = ? AND state = 'live'", &[Sql::Text(project.to_string())])?;
    if let Some(by) = by {
        out.retain(|s| s.by == *by);
    }
    out.sort_by_key(|s| s.next_at);
    Ok(out)
}

pub(crate) fn watches(conn: &Connection, project: &ProjectId, thread: Option<&ThreadId>) -> R<Vec<BoardWatch>> {
    let mut out: Vec<BoardWatch> = ctx::list(conn, "project = ?", &[Sql::Text(project.to_string())])?;
    if let Some(thread) = thread {
        out.retain(|w| w.thread == *thread);
    }
    Ok(out)
}

/// A channel's or the board's pace over a time back.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct BoardStats {
    pub scope: String,
    pub since: Millis,
    pub messages: u64,
    pub per_minute: f64,
    pub agents: Vec<String>,
    pub open_tasks: u64,
    pub live_leases: u64,
    pub head: u64,
}

/// A board's counts in a scope, of the channels `gate` lets the caller
/// read: a channel hidden from it adds nothing to them.
pub(crate) fn stats(conn: &Connection, project: &ProjectId, scope: &BoardScope, gate: &ReadGate, since: Millis, now: Millis) -> R<BoardStats> {
    let sql = format!(
        "SELECT body FROM {} WHERE gone = 0 AND project = ? AND seq > ? ORDER BY seq DESC LIMIT 20000",
        schema::table(RowKind::BoardPost)
    );
    // The seq a time back: the newest message older than it bounds the walk.
    let head = head(conn, project)?;
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(rusqlite::params![project.as_str(), 0i64])?;
    let mut messages = 0u64;
    let mut agents: BTreeSet<String> = BTreeSet::new();
    while let Some(row) = rows.next()? {
        let body: String = row.get(0)?;
        let post: BoardPost = serde_json::from_str(&body)?;
        if post.at < since {
            break;
        }
        if !scope.covers(&post.path) || !gate.allows(&post.path) {
            continue;
        }
        messages += 1;
        if matches!(post.by, Actor::Thread { .. }) {
            agents.insert(post.handle.clone());
        }
    }
    let mut open = tasks(conn, project, scope, &[TaskState::Waiting, TaskState::Ready, TaskState::Claimed, TaskState::Blocked], &Matcher::everything(), BOARD_READ_MOST)?;
    open.retain(|t| gate.allows(&t.path));
    let live = open.iter().filter(|t| t.task.as_ref().is_some_and(|t| t.claim.is_some())).count() as u64;
    let minutes = ((now - since).max(60_000) as f64) / 60_000.0;
    Ok(BoardStats {
        scope: scope.to_string(),
        since,
        messages,
        per_minute: (messages as f64 / minutes * 10.0).round() / 10.0,
        agents: agents.into_iter().collect(),
        open_tasks: open.len() as u64,
        live_leases: live,
        head,
    })
}

/// The messages of a board that changed after a revision, in seq order: the
/// rows a live frame carries. At most `most`; `true` when there were more.
pub(crate) fn changed(conn: &Connection, project: &ProjectId, rev: Revision, most: usize) -> R<(Vec<BoardPost>, bool)> {
    let sql = format!(
        "SELECT body FROM {} WHERE project = ? AND rev > ? AND gone = 0 ORDER BY rev LIMIT {}",
        schema::table(RowKind::BoardPost),
        most + 1
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(rusqlite::params![project.as_str(), rev.0 as i64])?;
    let mut out: Vec<BoardPost> = Vec::new();
    while let Some(row) = rows.next()? {
        let body: String = row.get(0)?;
        out.push(serde_json::from_str(&body)?);
    }
    let more = out.len() > most;
    out.truncate(most);
    out.sort_by_key(|p| p.seq);
    Ok((out, more))
}

/// The channels of these projects' boards that were made or posted in
/// after `rev`, each with its project. Read from the end of the revision
/// index, so it costs what changed, not what the boards hold.
pub(crate) fn touched(conn: &Connection, projects: &[ProjectId], rev: Revision) -> R<Vec<(ProjectId, BoardChannelId)>> {
    if projects.is_empty() {
        return Ok(Vec::new());
    }
    let marks = (0..projects.len()).map(|n| format!("?{}", n + 2)).collect::<Vec<_>>().join(", ");
    let sql = format!(
        "SELECT project, id FROM {channels} WHERE rev > ?1 AND project IN ({marks}) \
         UNION SELECT project, channel FROM {posts} WHERE rev > ?1 AND project IN ({marks}) \
         ORDER BY 1, 2",
        channels = schema::table(RowKind::BoardChannel),
        posts = schema::table(RowKind::BoardPost),
    );
    let mut params = vec![Sql::Integer(rev.0 as i64)];
    params.extend(projects.iter().map(|p| Sql::Text(p.to_string())));
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut found = stmt.query(params_from_iter(params.iter()))?;
    let mut out = Vec::new();
    while let Some(row) = found.next()? {
        let project: String = row.get(0)?;
        let channel: String = row.get(1)?;
        if let (Ok(project), Ok(channel)) = (ProjectId::parse(&project), BoardChannelId::parse(&channel)) {
            out.push((project, channel));
        }
    }
    Ok(out)
}

/// The projects among these whose board schedules were set, fired or
/// ended after `rev`: a schedule's row is no post and no channel, so
/// [`touched`] never names it, and a schedule may have no channel at all
/// (a wake). Read through the `rev` index, so it costs what changed.
pub(crate) fn schedules_touched(conn: &Connection, projects: &[ProjectId], rev: Revision) -> R<Vec<ProjectId>> {
    if projects.is_empty() {
        return Ok(Vec::new());
    }
    let sql = schedules_touched_sql(projects.len());
    let mut params = vec![Sql::Integer(rev.0 as i64)];
    params.extend(projects.iter().map(|p| Sql::Text(p.to_string())));
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut found = stmt.query(params_from_iter(params.iter()))?;
    // One row a schedule that changed: told once a project, in order.
    let mut out = BTreeSet::new();
    while let Some(row) = found.next()? {
        let project: String = row.get(0)?;
        if let Ok(project) = ProjectId::parse(&project) {
            out.insert(project);
        }
    }
    Ok(out.into_iter().collect())
}

/// The read [`schedules_touched`] makes for `projects` projects: `?1` the
/// revision, `?2` on the projects. `+project` keeps SQLite off the
/// `project, state` index, which walks every schedule a project ever had:
/// the `rev` index walks only what changed. No `DISTINCT` or `ORDER BY`
/// (a temporary B-tree): the caller keeps each project once.
pub fn schedules_touched_sql(projects: usize) -> String {
    let marks = (0..projects).map(|n| format!("?{}", n + 2)).collect::<Vec<_>>().join(", ");
    format!("SELECT project FROM {} WHERE rev > ?1 AND +project IN ({marks})", schema::table(RowKind::BoardSchedule))
}

/// A channel as a list shows it, for one reader.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ChannelView {
    #[serde(flatten)]
    pub channel: BoardChannel,
    pub unread: u32,
    pub pinned: bool,
    pub muted: bool,
}

pub(crate) fn channel_views(conn: &Connection, project: &ProjectId, reader: Option<&Actor>, archived: bool) -> R<(Vec<ChannelView>, Option<BoardRead>)> {
    let row = match reader {
        Some(reader) => read_row(conn, reader, project)?,
        None => None,
    };
    let mut out = Vec::new();
    for channel in channels(conn, project, archived)? {
        let seen = row.as_ref().map(|r| r.seen.get(&channel.path).copied().unwrap_or(0)).unwrap_or(0);
        let muted = row.as_ref().is_some_and(|r| r.muted.contains(&channel.path));
        let pinned = row.as_ref().is_some_and(|r| r.pinned.contains(&channel.path));
        let unread = if muted || reader.is_none() || seen >= channel.last_seq { 0 } else { unread(conn, &channel.id, seen)? };
        out.push(ChannelView { channel, unread, pinned, muted });
    }
    Ok((out, row))
}

/// The name of a schema's definition: built in, or registered.
pub(crate) fn schema_def(conn: &Connection, name: &str) -> R<Option<serde_json::Value>> {
    if let Some(def) = builtin_schema(name) {
        return Ok(Some(def));
    }
    Ok(ctx::get::<BoardSchema>(conn, name)?.map(|s| s.definition))
}

/// Who a typed name is on one project's board: a handle, a thread id, or
/// `outside:<name>`. Only a thread of that project the viewer may see is
/// found: another project's thread, or one across a sealed compartment,
/// reads as no thread at all.
pub(crate) fn who_of(conn: &Connection, project: &ProjectId, viewer: Option<&Thread>, typed: &str) -> R<(Who, String)> {
    let typed = typed.trim();
    if let Some(name) = typed.strip_prefix("outside:") {
        return Ok((Who { outside: Some(name.to_owned()), ..Who::default() }, format!("outside:{name}")));
    }
    // The owner's own thread outside projects asking of itself (`me`, its
    // id or its handle) on a board it works on: it is no thread of the
    // project, so no handle there finds it. Only itself: no other thread
    // outside the project is found this way.
    if let Some(me) = viewer.filter(|me| me.project.as_ref() != Some(project)) {
        let named = typed == "me" || typed == me.id.as_str() || (!me.handle.is_empty() && normalize_handle(typed) == me.handle);
        if named && owners_board(conn, me, project)? {
            return Ok((Who { thread: Some(me.id.clone()), role: me.role.clone(), ..Who::default() }, me.handle.clone()));
        }
    }
    let thread = if let Ok(id) = ThreadId::parse(typed) {
        match ctx::get::<Thread>(conn, id.as_str())? {
            Some(t) if t.project.as_ref() == Some(project) => threads_with_handle(conn, project, &t.handle, viewer)?.into_iter().find(|found| found.id == t.id),
            _ => None,
        }
    } else {
        threads_with_handle(conn, project, &normalize_handle(typed), viewer)?.pop()
    };
    match thread {
        Some(t) => Ok((Who { thread: Some(t.id.clone()), role: t.role.clone(), ..Who::default() }, t.handle.clone())),
        None => ctx::no(Rejected::board(BoardReason::NotFound, format!("no thread has the handle `{typed}`"), vec!["pill board read --all".into()])),
    }
}

/// Every label value of a key across a board, by how often: for pickers.
pub(crate) fn label_values(conn: &Connection, project: &ProjectId, key: &str) -> R<BTreeMap<String, u64>> {
    let sql = format!("SELECT value, COUNT(*) FROM {} WHERE gone = 0 AND project = ? AND key = ? GROUP BY value", schema::table(RowKind::BoardLabel));
    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt.query_map(rusqlite::params![project.as_str(), key], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? as u64)))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// For tests: whether a SQL is read through an index.
pub fn plan(conn: &Connection, sql: &str) -> Option<String> {
    let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).ok()?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(3)).ok()?;
    Some(rows.filter_map(Result::ok).collect::<Vec<_>>().join("; "))
}

#[cfg(test)]
mod tests {
    //! The label walk's scan budget (B87 follow-up): any `limit` scans up to
    //! [`SCAN_MOST`] seqs, only the sources at the edge are read again, a
    //! seq two sources give is looked at once, and a read back that the
    //! budget stops still says where to read on back from.
    use super::*;
    use crate::ctx::Stored;
    use serde_json::json;

    /// A board written row by row, as the reducer writes a message and its
    /// labels, without the commands around them.
    struct Board {
        conn: Connection,
        project: ProjectId,
        channel: BoardChannelId,
        seq: u64,
    }

    fn put<T: Stored>(conn: &Connection, row: &T) {
        let mut params = vec![Sql::Text(row.key()), Sql::Integer(1), Sql::Integer(1), Sql::Text(serde_json::to_string(row).unwrap())];
        params.extend(row.cols());
        conn.prepare_cached(&schema::sql(T::KIND).upsert).unwrap().execute(params_from_iter(params.iter())).unwrap();
    }

    fn post_id(seq: u64) -> String {
        format!("bpo_{seq:026}")
    }

    impl Board {
        fn new() -> Board {
            let conn = Connection::open_in_memory().unwrap();
            schema::create(&conn).unwrap();
            Board { conn, project: format!("prj_{:026}", 1).parse().unwrap(), channel: format!("bch_{:026}", 1).parse().unwrap(), seq: 0 }
        }

        /// A message by `handle`: a root, or a reply under the root with
        /// seq `under`; with `task`, labelled `kind=task`. Gives its seq.
        fn post(&mut self, handle: &str, under: Option<u64>, task: bool) -> u64 {
            self.seq += 1;
            let seq = self.seq;
            let labels: BTreeMap<String, String> = if task { [("kind".to_owned(), "task".to_owned())].into() } else { BTreeMap::new() };
            let post: BoardPost = serde_json::from_value(json!({
                "id": post_id(seq),
                "seq": seq,
                "channel": self.channel,
                "project": self.project,
                "path": "dev/hub",
                "parent": under.map(post_id),
                "root_seq": under,
                "by": Actor::Hub,
                "handle": handle,
                "body": format!("message {seq}"),
                "labels": labels,
                "at": 0,
                "rev": Revision::ZERO,
                "created_rev": Revision::ZERO,
            }))
            .unwrap();
            put(&self.conn, &post);
            for (key, value) in &post.labels {
                let row = BoardLabel {
                    post: post.id.clone(),
                    project: post.project.clone(),
                    channel: post.channel.clone(),
                    root: post.parent.clone().unwrap_or_else(|| post.id.clone()),
                    seq,
                    key: key.clone(),
                    value: value.clone(),
                    rev: Revision::ZERO,
                    created_rev: Revision::ZERO,
                };
                put(&self.conn, &row);
            }
            seq
        }

        /// `n` of B's replies under `root`, in one transaction.
        fn replies(&mut self, root: u64, n: usize) {
            self.conn.execute_batch("BEGIN").unwrap();
            for _ in 0..n {
                self.post("b", Some(root), false);
            }
            self.conn.execute_batch("COMMIT").unwrap();
        }

        fn query(&self, after: Option<u64>, before: Option<u64>, limit: u32) -> BoardQuery {
            BoardQuery { project: self.project.clone(), scope: BoardScope::All, thread: None, matcher: by_a(), after, before, limit }
        }

        fn read(&self, after: Option<u64>, before: Option<u64>, limit: u32) -> BoardView {
            read(&self.conn, &self.query(after, before, limit)).unwrap()
        }

        fn walk(&self, newer: bool, from: Option<u64>, limit: usize, scan_most: usize) -> LabelWalk {
            let m = by_a();
            label_walk(&self.conn, &self.project, &m.labels[0], newer, from, None, &m, limit, scan_most).unwrap()
        }

        /// Reads newest first, then follows `next`'s `--before` while a page
        /// says `more`: each page's seqs, newest page first. Fails on a page
        /// with `more` that offers no `--before`, or one that does not move
        /// back.
        fn follow_back(&self, limit: u32) -> Vec<Vec<u64>> {
            let mut pages = Vec::new();
            let mut before = None;
            for _ in 0..200 {
                let page = self.read(None, before, limit);
                let next = next_of(&page, &BoardScope::All);
                pages.push(page.posts.iter().map(|p| p.seq).collect());
                if !page.more {
                    assert!(next.iter().all(|n| !n.contains("--before")), "{next:?}");
                    return pages;
                }
                let on = next.iter().find_map(|n| n.split_once("--before ").map(|(_, at)| at.parse::<u64>().unwrap()));
                let on = on.unwrap_or_else(|| panic!("a page with more gave nothing to read back from: {next:?}"));
                assert!(before.is_none_or(|b| on < b), "a page with more must move back: {before:?} -> {on}");
                assert!(page.posts.iter().all(|p| p.seq >= on), "reading back from {on} would skip a message the page gave");
                before = Some(on);
            }
            panic!("paging back never ended");
        }

        /// Follows `cursor` from `after` while a page says `more`: each
        /// page's seqs, oldest page first.
        fn follow(&self, after: u64, limit: u32) -> Vec<Vec<u64>> {
            let mut pages = Vec::new();
            let mut at = after;
            for _ in 0..200 {
                let page = self.read(Some(at), None, limit);
                pages.push(page.posts.iter().map(|p| p.seq).collect());
                if !page.more {
                    return pages;
                }
                assert!(page.cursor > at, "a page with more must move the cursor on: {at} -> {}", page.cursor);
                at = page.cursor;
            }
            panic!("paging from {after} never ended");
        }
    }

    /// `kind=task` by A: a label walk whose label matches far more than the
    /// filter as a whole.
    fn by_a() -> Matcher {
        Matcher { by: vec!["a".into()], labels: vec![LabelMatch::parse("kind=task").unwrap()], ..Matcher::everything() }
    }

    /// B's 8 labelled roots, A's labelled root, then `notes` of B's replies
    /// to B's first root (non-matching, but given by that root's replies
    /// query), then one more message. Gives the seq before, A's root, and
    /// the newest seq.
    fn fixture(notes: usize) -> (Board, u64, u64, u64) {
        let mut b = Board::new();
        let start = b.post("b", None, false);
        let roots: Vec<u64> = (0..8).map(|_| b.post("b", None, true)).collect();
        let mine = b.post("a", None, true);
        b.replies(roots[0], notes);
        let head = b.post("b", None, false);
        (b, start, mine, head)
    }

    #[test]
    fn a_label_read_at_limit_one_reaches_past_300_non_matching_replies() {
        let (b, start, mine, _) = fixture(300);
        // Before: `take` 8 a round for 32 rounds moved the edge 256 replies
        // back at most, and the page was empty with nothing to read back from.
        let latest = b.read(None, None, 1);
        assert_eq!(latest.posts.iter().map(|p| p.seq).collect::<Vec<_>>(), vec![mine]);
        assert!(!latest.more);
        assert_eq!(b.follow_back(1), vec![vec![mine]]);
        assert_eq!(b.follow(start, 1), vec![vec![mine]]);

        // Only the sources at the edge are read again, each taking twice as
        // many as the last time: the label index and the 9 labelled roots'
        // replies (A's root among them) once (10), the busy root's replies
        // 8+16+32+64+128 then 256 with 52 left (5 more), the label index for
        // its last one (1).
        let walked = b.walk(false, None, 1, SCAN_MOST);
        assert_eq!(walked.posts.iter().map(|p| p.seq).collect::<Vec<_>>(), vec![mine]);
        assert!(!walked.more);
        assert_eq!(walked.queries, 16);
        // Every seq but the first and the newest (neither labelled nor a reply
        // under a labelled root) was looked at once.
        assert_eq!(walked.looked, 8 + 1 + 300);
        for limit in 2..=4 {
            assert_eq!(b.follow_back(limit), vec![vec![mine]], "limit {limit}");
            assert_eq!(b.follow(start, limit), vec![vec![mine]], "limit {limit}");
        }
    }

    #[test]
    fn a_label_walk_out_of_budget_says_how_far_it_looked_and_reads_on_from_there() {
        let (b, _, mine, head) = fixture(300);
        let replies_newest = head - 1;
        // 8 looked in round 1, 16 in round 2: the budget of 20 is spent.
        let walked = b.walk(false, None, 1, 20);
        assert!(walked.posts.is_empty());
        assert!(walked.more);
        assert_eq!(walked.looked, 24);
        assert_eq!(walked.cursor, Some(replies_newest + 1 - 24), "every seq from the cursor up was looked at");
        // Read back on from each cursor: it moves back every time and
        // reaches A's root, which ends the walk.
        let mut from = walked.cursor;
        let mut got = Vec::new();
        for pages in 0.. {
            assert!(pages < 100, "reading back never ended");
            let page = b.walk(false, from, 1, 20);
            got.extend(page.posts.iter().map(|p| p.seq));
            if !page.more {
                break;
            }
            assert!(page.cursor < from, "{from:?} -> {:?}", page.cursor);
            from = page.cursor;
        }
        assert_eq!(got, vec![mine]);

        // Reading forward, the budget's cursor is past everything looked at.
        let walked = b.walk(true, None, 1, 4);
        assert!(walked.more);
        assert_eq!(walked.posts.iter().map(|p| p.seq).collect::<Vec<_>>(), Vec::<u64>::new());
        assert_eq!(walked.cursor, Some(9), "the label index's 8th row: the edge after round 1");
    }

    #[test]
    fn a_read_back_the_scan_budget_stops_says_where_to_read_on_back_from() {
        // More non-matching replies than one read looks at.
        let (b, _, mine, _) = fixture(SCAN_MOST + 1000);
        let latest = b.read(None, None, 1);
        assert!(latest.posts.is_empty());
        assert!(latest.more);
        let back = latest.back.expect("an empty page with more says where to read back from");
        assert!(next_of(&latest, &BoardScope::All).contains(&format!("pill board read --all --before {back}")));
        assert_eq!(b.follow_back(1), vec![vec![], vec![mine]]);

        // The firehose walk too: A's one message under B's.
        let mut f = Board::new();
        let mine = f.post("a", None, false);
        f.replies(mine, SCAN_MOST + 1000);
        let mut q = f.query(None, None, 1);
        q.matcher = Matcher { by: vec!["a".into()], ..Matcher::everything() };
        let latest = read(&f.conn, &q).unwrap();
        assert!(latest.posts.is_empty() && latest.more);
        let back = latest.back.expect("an empty page with more says where to read back from");
        assert!(next_of(&latest, &BoardScope::All).contains(&format!("pill board read --all --before {back}")));
        q.before = Some(back);
        let older = read(&f.conn, &q).unwrap();
        assert_eq!(older.posts.iter().map(|p| p.seq).collect::<Vec<_>>(), vec![mine]);
        assert!(!older.more);
    }

    #[test]
    fn a_seq_two_sources_give_in_different_rounds_is_read_once() {
        // A's labelled root, A's labelled reply to it (in the label index
        // and in that root's replies), 20 of B's labelled roots, then 3 of
        // B's replies to A's root: at limit 1 the replies query gives A's
        // reply in round 1, the label index only in round 2.
        let mut b = Board::new();
        let start = b.post("b", None, false);
        let root = b.post("a", None, true);
        let reply = b.post("a", Some(root), true);
        for _ in 0..20 {
            b.post("b", None, true);
        }
        b.replies(root, 3);
        b.post("b", None, false);

        assert_eq!(b.follow_back(1), vec![vec![reply], vec![root]]);
        assert_eq!(b.follow(start, 1), vec![vec![root], vec![reply]]);
        for limit in 2..=4 {
            assert_eq!(b.follow_back(limit), vec![vec![root, reply]], "limit {limit}");
            assert_eq!(b.follow(start, limit), vec![vec![root, reply]], "limit {limit}");
        }
        // Unfiltered by author, every labelled message and every reply under
        // a labelled root comes once, in seq order.
        let every: Vec<u64> = ((root)..=(root + 1 + 20 + 3)).collect();
        for limit in 1..=3 {
            let mut q = b.query(None, None, limit);
            q.matcher = Matcher { labels: vec![LabelMatch::parse("kind=task").unwrap()], ..Matcher::everything() };
            let mut got = Vec::new();
            loop {
                let page = read(&b.conn, &q).unwrap();
                got.splice(0..0, page.posts.iter().map(|p| p.seq));
                if !page.more {
                    break;
                }
                q.before = Some(page.back.expect("a read back with more says where to go on from"));
            }
            assert_eq!(got, every, "limit {limit}");
        }
    }

    /// A read of several threads (`threads`) looks at most [`SCAN_MOST`]
    /// replies in all, not that many a thread (P0-A1 Minor 4): once that is
    /// spent, the threads not read yet are deferred, in the order asked; a
    /// thread whose scan the rest of the budget stopped short of a match is
    /// deferred too, and read whole on the next page. The first thread read
    /// has the whole budget, so every page reads one at least.
    #[test]
    fn a_batch_of_threads_shares_one_scan_budget_and_defers_the_rest() {
        let mut b = Board::new();
        let by_a = Matcher { by: vec!["a".into()], ..Matcher::everything() };
        let threads = |b: &Board, seqs: &[u64]| read_threads(&b.conn, &b.project, seqs, &by_a, None, None, &ReadGate::open()).unwrap();
        let last = |view: &BoardView| view.threads.iter().map(|t| (t.root.seq, t.last.as_ref().map(|p| p.seq))).collect::<Vec<_>>();
        // A busy thread with no match that spends all but 100 of the budget;
        // one whose match is under 300 newer replies; one whose newest is.
        let busy = b.post("b", None, false);
        b.replies(busy, SCAN_MOST - 100);
        let deep = b.post("b", None, false);
        let deep_a = b.post("a", Some(deep), false);
        b.replies(deep, 300);
        let near = b.post("b", None, false);
        let near_a = b.post("a", Some(near), false);

        let page = threads(&b, &[busy, deep, near]);
        assert_eq!(last(&page), vec![(busy, None)]);
        assert_eq!(page.deferred, vec![deep, near], "the deep thread's scan stopped short on what was left");
        assert!(page.more && page.unchanged.is_empty() && page.missing.is_empty());
        let page = threads(&b, &page.deferred);
        assert_eq!(last(&page), vec![(deep, Some(deep_a)), (near, Some(near_a))]);
        assert!(page.deferred.is_empty() && !page.more);

        // The first thread read has the whole budget: one with more replies
        // than it is read as one thread's read is (no match found), and the
        // rest wait for the next page.
        let huge = b.post("b", None, false);
        b.replies(huge, SCAN_MOST + 500);
        let page = threads(&b, &[huge, near, deep, near]);
        assert_eq!(last(&page), vec![(huge, None)]);
        assert_eq!(page.deferred, vec![near, deep], "each once, in the order asked");
        // Asked by a reply's seq, a thread is deferred by its root's.
        let page = threads(&b, &[huge, near_a]);
        assert_eq!(page.deferred, vec![near]);
        // A batch within the budget defers nothing.
        let page = threads(&b, &[near, deep]);
        assert_eq!(last(&page), vec![(near, Some(near_a)), (deep, Some(deep_a))]);
        assert!(page.deferred.is_empty() && !page.more);
    }

    /// A board whose roots say their newest reply, as the reducer keeps
    /// them, read as the channel `dev/hub`.
    impl Board {
        fn channelled() -> Board {
            let b = Board::new();
            let channel: BoardChannel = serde_json::from_value(json!({
                "id": b.channel,
                "project": b.project,
                "path": "dev/hub",
                "name": "dev/hub",
                "by": Actor::Hub,
                "at": 0,
                "rev": Revision::ZERO,
                "created_rev": Revision::ZERO,
            }))
            .unwrap();
            put(&b.conn, &channel);
            b
        }

        /// A reply under `root`, which then says it is its newest.
        fn reply(&mut self, root: u64) -> u64 {
            let seq = self.post("b", Some(root), false);
            let mut top = post_at(&self.conn, &self.project, root).unwrap().unwrap();
            top.replies += 1;
            top.last_reply_seq = Some(seq);
            put(&self.conn, &top);
            seq
        }

        fn channel_query(&self, after: Option<u64>, before: Option<u64>) -> BoardQuery {
            BoardQuery { scope: BoardScope::Channel("dev/hub".into()), matcher: Matcher::everything(), ..self.query(after, before, 15) }
        }

        fn channel(&self, after: Option<u64>, before: Option<u64>) -> BoardView {
            read(&self.conn, &self.channel_query(after, before)).unwrap()
        }
    }

    /// Each summary's root and newest reply shown.
    fn lasts(view: &BoardView) -> Vec<(u64, Option<u64>)> {
        view.threads.iter().map(|t| (t.root.seq, t.last.as_ref().map(|p| p.seq))).collect()
    }

    #[test]
    fn a_channel_read_between_two_seqs_shows_no_reply_outside_them() {
        let mut b = Board::channelled();
        let r = b.post("b", None, false);
        let early = b.reply(r);
        let a = b.reply(r);
        let at = b.reply(r);
        let past = b.reply(r);
        let view = b.channel(Some(early), Some(at));
        assert_eq!(lasts(&view), vec![(r, Some(a))]);
        assert_eq!((view.threads[0].moved, view.cursor), (Some(a), a));
        // Following the cursor gives what the bound held back.
        assert_eq!(lasts(&b.channel(Some(view.cursor), None)), vec![(r, Some(past))]);
        // `latest_only` of a channel names no thread: the same read.
        let latest = read_thread_latest(&b.conn, &b.channel_query(Some(early), Some(at))).unwrap();
        assert_eq!((lasts(&latest), latest.cursor), (vec![(r, Some(a))], a));
    }

    #[test]
    fn a_root_between_two_seqs_whose_replies_are_past_them_shows_none() {
        let mut b = Board::channelled();
        let start = b.post("b", None, false);
        let r = b.post("b", None, false);
        let reply = b.reply(r);
        let view = b.channel(Some(start), Some(reply));
        assert_eq!((lasts(&view), view.cursor), (vec![(r, None)], r));
    }

    #[test]
    fn a_channel_read_back_from_a_seq_shows_and_reaches_nothing_at_or_past_it() {
        let mut b = Board::channelled();
        b.seq = 10;
        let first = b.post("b", None, false);
        let second = b.post("b", None, false);
        let quiet = b.post("b", None, false);
        let below = b.reply(first);
        let before = b.reply(first);
        b.reply(second);
        b.reply(first);
        let view = b.channel(None, Some(before));
        assert_eq!(lasts(&view), vec![(first, Some(below)), (second, None), (quiet, None)]);
        assert_eq!(view.cursor, below);
        // A root whose only replies are at or past `before`: its own seq.
        let view = b.channel(None, Some(second + 1));
        assert_eq!((lasts(&view), view.cursor), (vec![(first, None), (second, None)], second));
        // Before the first root there is nothing, and nothing is passed.
        for before in [0, 5, first] {
            let view = b.channel(None, Some(before));
            assert!(view.threads.is_empty() && !view.more);
            assert_eq!(view.cursor, before.saturating_sub(1), "before {before}");
        }
    }

    #[test]
    fn a_channel_read_with_no_before_shows_each_threads_newest_reply() {
        let mut b = Board::channelled();
        let first = b.post("b", None, false);
        let second = b.post("b", None, false);
        let quiet = b.post("b", None, false);
        let two = b.reply(second);
        b.reply(first);
        let one = b.reply(first);
        let view = b.channel(None, None);
        assert_eq!((lasts(&view), view.cursor), (vec![(first, Some(one)), (second, Some(two)), (quiet, None)], one));
        let view = b.channel(Some(quiet), None);
        assert_eq!((lasts(&view), view.cursor), (vec![(second, Some(two)), (first, Some(one))], one));
        // A `before` past every reply shows them as no `before` does.
        let view = b.channel(None, Some(one + 1));
        assert_eq!((lasts(&view), view.cursor), (vec![(first, Some(one)), (second, Some(two)), (quiet, None)], one));
    }

    /// The cursors of a channel, a thread and a thread's newest reply read
    /// back from `before`.
    fn cursors_back(b: &Board, root: u64, before: u64) -> [u64; 3] {
        let thread = BoardQuery { thread: Some(root), matcher: Matcher::everything(), ..b.query(None, Some(before), 15) };
        [b.channel(None, Some(before)).cursor, read(&b.conn, &thread).unwrap().cursor, read_thread_latest(&b.conn, &thread).unwrap().cursor]
    }

    #[test]
    fn a_channel_read_back_from_past_the_head_reaches_the_head_at_most() {
        // A board with no message, then one whose messages are elsewhere.
        let mut b = Board::channelled();
        for before in [0, 1, 2, 1_000_000] {
            let view = b.channel(None, Some(before));
            assert_eq!((view.threads.len(), view.head, view.cursor), (0, 0, 0), "before {before}");
        }
        let here = b.channel.clone();
        b.channel = format!("bch_{:026}", 2).parse().unwrap();
        for _ in 0..5 {
            b.post("b", None, false);
        }
        b.channel = here;
        for (before, cursor) in [(0, 0), (1, 0), (2, 1), (5, 4), (6, 5), (7, 5), (1_000_000, 5)] {
            let view = b.channel(None, Some(before));
            assert_eq!((view.threads.len(), view.head, view.cursor), (0, 5, cursor), "before {before}");
        }
        // Between two seqs with nothing there, it stays at `after`.
        assert_eq!(b.channel(Some(2), Some(1_000_000)).cursor, 2);
        // Reading on from the cursor gives the next thread posted.
        let cursor = b.channel(None, Some(1_000_000)).cursor;
        let next = b.post("b", None, false);
        assert_eq!(lasts(&b.channel(Some(cursor), None)), vec![(next, None)]);
        assert_eq!(b.channel(None, Some(1_000_000)).cursor, next);
    }

    #[test]
    fn a_thread_read_back_with_no_reply_below_reaches_neither_before_nor_past_the_head() {
        let mut b = Board::channelled();
        let root = b.post("b", None, false);
        assert_eq!(cursors_back(&b, root, 1_000_000), [root; 3]);
        // At or below the root, a thread is read to its root.
        assert_eq!(cursors_back(&b, root, 0), [0, root, root]);
        assert_eq!(cursors_back(&b, root, root), [0, root, root]);
        let other = b.post("b", None, false);
        let reply = b.reply(root);
        assert_eq!(cursors_back(&b, root, reply), [other; 3]);
        // The reply at `before` was not given: reading on gives it.
        let on = BoardQuery { thread: Some(root), matcher: Matcher::everything(), ..b.query(Some(other), None, 15) };
        assert_eq!(read(&b.conn, &on).unwrap().posts.iter().map(|p| p.seq).collect::<Vec<_>>(), [reply]);
        assert_eq!(cursors_back(&b, root, 1_000_000), [reply; 3]);
        // `latest_only` between two seqs with no reply there.
        let between = BoardQuery { after: Some(reply), before: Some(1_000_000), ..on };
        assert_eq!(read_thread_latest(&b.conn, &between).unwrap().cursor, reply);
    }

    #[test]
    fn a_thread_read_back_reaches_its_newest_reply_given_not_its_oldest() {
        let mut b = Board::channelled();
        let root = b.post("b", None, false);
        let replies: Vec<u64> = (0..5).map(|_| b.reply(root)).collect();
        let query = |after: Option<u64>, before: Option<u64>, limit: u32| BoardQuery { thread: Some(root), matcher: Matcher::everything(), ..b.query(after, before, limit) };
        let seqs = |view: &BoardView| view.posts.iter().map(|p| p.seq).collect::<Vec<_>>();
        // A page with older replies left, then one read to the root.
        for (limit, given, back) in [(2, &replies[2..4], Some(replies[2])), (15, &replies[..4], None)] {
            let view = read(&b.conn, &query(None, Some(replies[4]), limit)).unwrap();
            assert_eq!((seqs(&view), view.cursor, view.back), (given.to_vec(), replies[3], back), "limit {limit}");
            // Read on from it: the reply at `before`, and none given twice.
            assert_eq!(seqs(&read(&b.conn, &query(Some(view.cursor), None, 15)).unwrap()), [replies[4]], "limit {limit}");
        }
        // With older ones left, `next` still reads on back from the oldest.
        let view = read(&b.conn, &query(None, Some(replies[4]), 2)).unwrap();
        assert_eq!(next_of(&view, &BoardScope::All), [format!("pill board read {root} --before {}", replies[2])]);
        // No reply matches: every one below `before` was looked at.
        let none = BoardQuery { matcher: by_a(), ..query(None, Some(replies[4]), 15) };
        let view = read(&b.conn, &none).unwrap();
        assert_eq!((seqs(&view), view.cursor, view.more), (vec![], replies[3], false));
        // Read on, between two seqs or not, the cursor is as it was.
        assert_eq!(read(&b.conn, &query(Some(replies[0]), Some(replies[3]), 15)).unwrap().cursor, replies[2]);
        assert_eq!(read(&b.conn, &query(None, None, 2)).unwrap().cursor, replies[1]);
    }

    #[test]
    fn a_stream_read_back_with_no_match_skips_nothing_at_or_past_before() {
        let labelled = by_a();
        let by_author = Matcher { by: vec!["a".into()], ..Matcher::everything() };
        for scope in [BoardScope::All, BoardScope::parse("dev/").unwrap()] {
            // A label filter reads the label index, any other the board.
            for matcher in [&labelled, &by_author] {
                let mut b = Board::new();
                let stream = |b: &Board, after: Option<u64>, before: Option<u64>| {
                    let q = BoardQuery { scope: scope.clone(), matcher: Matcher { scope: scope.clone(), ..matcher.clone() }, ..b.query(after, before, 15) };
                    let view = read(&b.conn, &q).unwrap();
                    (view.posts.iter().map(|p| p.seq).collect::<Vec<_>>(), view.cursor)
                };
                // A board with no message.
                for before in [None, Some(0), Some(1), Some(1_000_000)] {
                    assert_eq!(stream(&b, None, before), (vec![], 0), "{scope} before {before:?}");
                }
                for _ in 0..3 {
                    b.post("b", None, true);
                }
                let mine = b.post("a", None, true);
                let head = b.post("b", None, true);
                for before in 0..=mine {
                    let (given, cursor) = stream(&b, None, Some(before));
                    assert_eq!((given, cursor), (vec![], before.saturating_sub(1)), "{scope} before {before}");
                    // Reading on from it gives the match at or past `before`.
                    assert_eq!(stream(&b, Some(cursor), None).0, [mine], "{scope} before {before}");
                }
                // With a match: the newest given, whatever `before`.
                for before in [None, Some(head), Some(head + 1), Some(1_000_000)] {
                    assert_eq!(stream(&b, None, before), (vec![mine], mine), "{scope} before {before:?}");
                }
                // Between two seqs with no match, it stays at or past `after`
                // and below `before`.
                let (given, cursor) = stream(&b, Some(1), Some(mine));
                assert!(given.is_empty() && (1..mine).contains(&cursor), "{scope}: {cursor}");
            }
            // No match on the whole board: the head, never past it, so a
            // message yet to be posted is read.
            let mut b = Board::new();
            b.post("b", None, true);
            let head = b.post("b", None, true);
            let q = |after, before| BoardQuery { scope: scope.clone(), matcher: Matcher { scope: scope.clone(), ..by_a() }, ..b.query(after, before, 15) };
            let (all, bounded) = (q(None, None), q(None, Some(1_000_000)));
            assert_eq!(read(&b.conn, &all).unwrap().cursor, head, "{scope}");
            assert_eq!(read(&b.conn, &bounded).unwrap().cursor, head, "{scope}");
            let on = q(Some(head), None);
            let next = b.post("a", None, true);
            assert_eq!(read(&b.conn, &on).unwrap().posts.iter().map(|p| p.seq).collect::<Vec<_>>(), [next], "{scope}");
        }
    }

    /// The root of a thread asked for by seq comes even when `before` is at
    /// or below it, with no reply; a stream or a channel gives no such root.
    #[test]
    fn a_thread_asked_for_by_seq_gives_its_root_wherever_before_is() {
        let mut b = Board::channelled();
        let first = b.post("b", None, false);
        let second = b.post("b", None, false);
        let root = b.post("b", None, false);
        b.reply(root);
        for (before, below) in [(first, vec![]), (second, vec![first]), (root, vec![first, second])] {
            let of = |thread: Option<u64>, after: Option<u64>| BoardQuery { thread, matcher: Matcher::everything(), ..b.query(after, Some(before), 15) };
            let threads = |after: Option<u64>| read_threads(&b.conn, &b.project, &[root], &Matcher::everything(), after, Some(before), &ReadGate::open()).unwrap();
            for view in [read(&b.conn, &of(Some(root), None)).unwrap(), read_thread_latest(&b.conn, &of(Some(root), None)).unwrap()] {
                assert_eq!((view.root.map(|r| r.seq), view.posts.len()), (Some(root), 0), "before {before}");
            }
            assert_eq!(lasts(&threads(None)), [(root, None)], "before {before}");
            // On `after` too, a thread with nothing between them is left out.
            let view = threads(Some(0));
            assert_eq!((lasts(&view), view.unchanged), (vec![], vec![root]), "before {before}");
            assert_eq!(read(&b.conn, &of(None, None)).unwrap().posts.iter().map(|p| p.seq).collect::<Vec<_>>(), below, "before {before}");
            assert_eq!(b.channel(None, Some(before)).threads.iter().map(|t| t.root.seq).collect::<Vec<_>>(), below, "before {before}");
        }
    }

    /// `before` bounds the messages given, not what was since written on
    /// one: the reducer keeps no older version of a row to give instead. If
    /// it ever does, the second half of this test is what changes.
    #[test]
    fn before_holds_back_later_messages_but_gives_a_root_as_it_is_now() {
        let mut b = Board::channelled();
        let root = b.post("b", None, true);
        let below = b.reply(root);
        let before = b.reply(root);
        let later = b.post("b", None, false);
        // Settled and labelled after `before` was posted, in place.
        let mut top = post_at(&b.conn, &b.project, root).unwrap().unwrap();
        top.task = Some(serde_json::from_value(json!({ "state": "completed", "owner": Actor::Hub, "lease_default": 900, "result": "approved", "settled_at": 9 })).unwrap());
        top.labels.insert("verdict".into(), "approve".into());
        put(&b.conn, &top);

        let of = |thread: Option<u64>, scope: BoardScope| BoardQuery { thread, scope, matcher: Matcher::everything(), ..b.query(None, Some(before), 15) };
        let views = [
            ("channel", b.channel(None, Some(before))),
            ("thread", read(&b.conn, &of(Some(root), BoardScope::All)).unwrap()),
            ("latest_only", read_thread_latest(&b.conn, &of(Some(root), BoardScope::All)).unwrap()),
            ("threads", read_threads(&b.conn, &b.project, &[root], &Matcher::everything(), None, Some(before), &ReadGate::open()).unwrap()),
            ("all", read(&b.conn, &of(None, BoardScope::All)).unwrap()),
        ];
        for (shape, view) in &views {
            let roots = view.threads.iter().map(|t| &t.root).chain(&view.root);
            let given: Vec<&BoardPost> = roots.chain(view.threads.iter().filter_map(|t| t.last.as_ref())).chain(&view.posts).collect();
            // Every message below `before`, and none at or past it.
            assert_eq!(given.iter().map(|p| p.seq).collect::<Vec<_>>(), [root, below], "{shape}");
            assert!(view.cursor < before && before < later, "{shape}: {}", view.cursor);
            // The root is the row of now.
            let task = given[0].task.as_ref().expect("a task");
            assert_eq!((task.state, task.result.as_deref()), (TaskState::Completed, Some("approved")), "{shape}");
            assert_eq!(given[0].labels.get("verdict").map(String::as_str), Some("approve"), "{shape}");
            assert_eq!(given[0].last_reply_seq, Some(before), "{shape}");
        }
    }
}
