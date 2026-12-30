//! Who may record, change and read outward actions (`outward.record`,
//! `outward.list`), and what a caller sees of them.
//!
//! - A contact's conversation or routine: nothing, ever.
//! - A project's thread: its own project's alone, and only while its whole
//!   reach sees its project (a thread under a sealed parent, a straddler,
//!   reads none). Another project named, sealed or open or not there, is
//!   refused in the same words as one that does not exist, and never
//!   looked up first.
//! - A thread outside projects (the owner's assistant, his routines' runs,
//!   Home): each project its whole reach sees (`sees_thread`, strict: a
//!   helper under a sealed thread sees no open project), not archived; for
//!   reads, only those whose memory is on, and only actions recorded since
//!   it came on. Writes are held to the same projects, so nothing is
//!   written where it could not be read. A project it may not see and one
//!   that is not there are refused alike. Work outside projects where its
//!   reach sees open work: all of it for the owner's own threads, only what
//!   work recorded for any other (`OutwardRecorder`).
//! - The member and the hub: every project, and work outside projects.
//!
//! Every read is held in SQL: the projects and work it may see, its status,
//! its time window, newest first, and a limit where no words are matched.

use std::collections::BTreeMap;

use pill_proto::reads::TimeRange;
use pill_proto::*;
use rusqlite::types::Value as Sql;
use rusqlite::{params_from_iter, Connection};
use serde::de::{Error as _, IgnoredAny, MapAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::{json, Value};

use crate::ctx::{self, no, not_allowed, R};
use crate::reduce::assistant::{Owners, Whose};

/// Who is asking, as outward actions tell callers apart.
pub(crate) enum Caller {
    /// The member or the hub.
    Member,
    /// A thread of a project: its own project alone.
    Project { own: ProjectId, row: Box<Thread> },
    /// A thread outside projects, not a contact's; `owners`: the owner's
    /// own (`board::owners_outside_projects`).
    Outside { row: Box<Thread>, owners: bool },
}

impl Caller {
    /// Whose what it records outside projects is.
    pub(crate) fn recorder(&self) -> OutwardRecorder {
        match self {
            Caller::Member | Caller::Outside { owners: true, .. } => OutwardRecorder::Owner,
            Caller::Project { .. } | Caller::Outside { owners: false, .. } => OutwardRecorder::Work,
        }
    }
}

/// The words every refusal to a contact's conversation says.
const CONTACTS_NONE: &str = "a contact's conversation records and reads no outward actions";

/// Whether a thread is a contact's: tagged for a contact who is not the
/// owner, or opened by a contact's channel or routine.
pub(crate) fn contacts(conn: &Connection, row: &Thread) -> R<bool> {
    Ok(match Owners::of(conn)?.whose(row)? {
        Whose::Contact { .. } => true,
        Whose::Tagged(tag) => tag.contact_tier != Tier::Owner,
        Whose::Owner | Whose::Work => false,
    })
}

/// The caller, or why it may not touch outward actions at all.
pub(crate) fn caller_of(conn: &Connection, actor: &Actor) -> R<Caller> {
    match actor {
        Actor::Member { .. } | Actor::Hub => Ok(Caller::Member),
        Actor::Thread { thread } => {
            let row: Thread = ctx::need(conn, thread.as_str())?;
            if contacts(conn, &row)? {
                return not_allowed(CONTACTS_NONE);
            }
            Ok(match row.project.clone() {
                Some(own) => Caller::Project { own, row: Box::new(row) },
                None => {
                    let owners = crate::board::owners_outside_projects(conn, &row)?;
                    Caller::Outside { row: Box::new(row), owners }
                }
            })
        }
        Actor::Routine { .. } => not_allowed("a routine's run records outward actions from its thread"),
        Actor::Outside { .. } | Actor::Page { .. } => not_allowed("outward actions are the workspace's"),
    }
}

/// Whether a thread's whole reach sees work outside projects: across no
/// sealed compartment.
pub(crate) fn sees_projectless(conn: &Connection, row: &Thread) -> R<bool> {
    let look = crate::registry::Look(conn);
    let mine = reaching_of(row, &look)?;
    Ok(sees_thread(&mine, &Reaching::work(ReachCtx::default())))
}

/// Whether a thread's whole reach sees `project`'s work, strictly
/// (`sees_thread`): a thread with a sealed side sees no project outside
/// it, a straddler none at all. False for a project that is not there.
pub(crate) fn sees_project(conn: &Connection, row: &Thread, project: &ProjectId) -> R<bool> {
    if ctx::get::<Project>(conn, project.as_str())?.is_none() {
        return Ok(false);
    }
    let look = crate::registry::Look(conn);
    let work = Reaching::work(reach_ctx_of(Some(project), &look)?);
    Ok(sees_thread(&reaching_of(row, &look)?, &work))
}

/// A project a thread outside projects may read and write outward actions
/// of: there, not archived, and seen by its whole reach ([`sees_project`]).
/// None for any other, alike.
pub(crate) fn outside_sees(conn: &Connection, row: &Thread, project: &ProjectId) -> R<Option<Project>> {
    let Some(found) = ctx::get::<Project>(conn, project.as_str())? else { return Ok(None) };
    if found.state == ProjectState::Archived || !sees_project(conn, row, project)? {
        return Ok(None);
    }
    Ok(Some(found))
}

/// The refusal for a project not there, or one the caller may not see.
pub(crate) fn no_project<T>(project: &ProjectId) -> R<T> {
    no(Rejected::not_found(RowRef::new(RowKind::Project, project.to_string())))
}

/// Which actions outside projects a caller reads.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Loose {
    /// None.
    #[default]
    None,
    /// Every one: the member, the owner's own threads.
    All,
    /// Those work recorded: any other thread outside projects.
    Work,
}

/// What a caller reads: each project with its name and from when, and
/// which actions outside projects.
#[derive(Debug, Default)]
pub(crate) struct Visible {
    pub projects: BTreeMap<ProjectId, (String, Millis)>,
    pub loose: Loose,
}

/// Whether `caller` may read and change `action`: as [`visible`] holds
/// its reads, a project's memory aside.
pub(crate) fn may_touch(conn: &Connection, caller: &Caller, action: &OutwardAction) -> R<bool> {
    Ok(match caller {
        Caller::Member => true,
        Caller::Project { own, row } => action.project.as_ref() == Some(own) && sees_project(conn, row, own)?,
        Caller::Outside { row, owners } => match &action.project {
            Some(pid) => outside_sees(conn, row, pid)?.is_some(),
            None => sees_projectless(conn, row)? && (*owners || action.recorder == OutwardRecorder::Work),
        },
    })
}

/// What `actor` reads of outward actions, held to `project` when named.
pub(crate) fn visible(conn: &Connection, actor: &Actor, project: Option<&ProjectId>) -> R<Visible> {
    let mut seen = Visible::default();
    match caller_of(conn, actor)? {
        Caller::Member => match project {
            Some(pid) => {
                let found: Project = match ctx::get(conn, pid.as_str())? {
                    Some(found) => found,
                    None => return no_project(pid),
                };
                seen.projects.insert(found.id, (found.name, Millis::MIN));
            }
            None => {
                for found in ctx::list::<Project>(conn, "1", &[])? {
                    if found.state != ProjectState::Archived {
                        seen.projects.insert(found.id, (found.name, Millis::MIN));
                    }
                }
                seen.loose = Loose::All;
            }
        },
        Caller::Project { own, row } => {
            // Never looked up: another project is not there, as far as it is
            // told.
            if let Some(other) = project.filter(|pid| **pid != own) {
                return no_project(other);
            }
            // A thread whose reach does not see its own project's work (one
            // under a sealed parent) reads none of it.
            if sees_project(conn, &row, &own)? {
                let name = ctx::get::<Project>(conn, own.as_str())?.map(|p| p.name).unwrap_or_default();
                seen.projects.insert(own, (name, Millis::MIN));
            }
        }
        Caller::Outside { row, owners } => {
            let remembered = |found: Project| -> Option<(ProjectId, (String, Millis))> {
                let since = found.settings.memory.remembered_from()?;
                Some((found.id, (found.name, since)))
            };
            match project {
                Some(pid) => {
                    if !sees_project(conn, &row, pid)? {
                        return no_project(pid);
                    }
                    if let Some(found) = outside_sees(conn, &row, pid)? {
                        seen.projects.extend(remembered(found));
                    }
                }
                None => {
                    for found in ctx::list::<Project>(conn, "1", &[])? {
                        if found.state == ProjectState::Archived || !sees_project(conn, &row, &found.id)? {
                            continue;
                        }
                        seen.projects.extend(remembered(found));
                    }
                    if sees_projectless(conn, &row)? {
                        seen.loose = if owners { Loose::All } else { Loose::Work };
                    }
                }
            }
        }
    }
    Ok(seen)
}

/// `seen` as Memory reads it: held to `scope` (a project it leaves out,
/// and the work outside projects if it leaves that out, is never read),
/// and each project to when its memory came on (one whose memory is off
/// read not at all), as the hub holds each hit after. Held before any SQL
/// `LIMIT`, so a busier project never crowds out the ones asked for.
pub(crate) fn remembered(conn: &Connection, mut seen: Visible, scope: &ProjectScope) -> R<Visible> {
    seen.projects.retain(|pid, _| scope.passes(Some(pid)));
    if !scope.passes(None) {
        seen.loose = Loose::None;
    }
    let mut kept = BTreeMap::new();
    for (pid, (name, since)) in std::mem::take(&mut seen.projects) {
        let Some(found) = ctx::get::<Project>(conn, pid.as_str())? else { continue };
        if let Some(from) = found.settings.memory.remembered_from() {
            kept.insert(pid, (name, since.max(from)));
        }
    }
    seen.projects = kept;
    Ok(seen)
}

/// What one read of outward actions is held to besides what the caller
/// sees: its statuses, when each last changed or was recorded, a window it
/// went on in at some time (`TimeRange::overlaps` over when it was
/// recorded and last changed), and how many, newest change first.
#[derive(Debug, Default)]
pub(crate) struct Held<'a> {
    pub statuses: &'a [OutwardActionStatus],
    pub updated_from: Option<Millis>,
    pub created_from: Option<Millis>,
    pub within: Option<TimeRange>,
    pub limit: Option<usize>,
}

/// The SQL that holds a read to what `seen` holds, with its parameters;
/// none when it holds nothing.
fn scope_sql(seen: &Visible) -> Option<(String, Vec<Sql>)> {
    let mut either: Vec<String> = Vec::new();
    let mut params: Vec<Sql> = Vec::new();
    for (pid, (_, since)) in &seen.projects {
        params.push(Sql::Text(pid.to_string()));
        if *since == Millis::MIN {
            either.push("project = ?".into());
        } else {
            either.push("(project = ? AND json_extract(body, '$.created_at') >= ?)".into());
            params.push(Sql::Integer(*since));
        }
    }
    match seen.loose {
        Loose::None => {}
        Loose::All => either.push("project IS NULL".into()),
        Loose::Work => {
            either.push("(project IS NULL AND json_extract(body, '$.recorder') = ?)".into());
            params.push(Sql::Text(OutwardRecorder::Work.as_str().into()));
        }
    }
    (!either.is_empty()).then(|| (format!("({})", either.join(" OR ")), params))
}

/// The condition and parameters of a read held to `seen` and `held`.
fn where_of(seen: &Visible, held: &Held) -> Option<(String, Vec<Sql>)> {
    let (mut cond, mut params) = scope_sql(seen)?;
    if !held.statuses.is_empty() {
        cond.push_str(&format!(" AND status IN ({})", vec!["?"; held.statuses.len()].join(", ")));
        params.extend(held.statuses.iter().map(|s| Sql::Text(s.as_str().into())));
    }
    if let Some(from) = held.updated_from {
        cond.push_str(" AND updated_at >= ?");
        params.push(Sql::Integer(from));
    }
    if let Some(from) = held.created_from {
        cond.push_str(" AND json_extract(body, '$.created_at') >= ?");
        params.push(Sql::Integer(from));
    }
    // As `TimeRange::overlaps` reads a span: its later end at or after
    // `after`, its earlier end before `before`.
    if let Some(within) = &held.within {
        if let Some(after) = within.after {
            cond.push_str(" AND MAX(updated_at, json_extract(body, '$.created_at')) >= ?");
            params.push(Sql::Integer(after));
        }
        if let Some(before) = within.before {
            cond.push_str(" AND MIN(updated_at, json_extract(body, '$.created_at')) < ?");
            params.push(Sql::Integer(before));
        }
    }
    Some((cond, params))
}

/// The actions `seen` holds as `held` holds them, each with its project's
/// name, newest change first.
pub(crate) fn fetch(conn: &Connection, seen: &Visible, held: &Held) -> R<Vec<(OutwardAction, Option<String>)>> {
    let Some((cond, mut params)) = where_of(seen, held) else { return Ok(Vec::new()) };
    let mut sql = format!("SELECT body FROM {} WHERE gone = 0 AND {cond} ORDER BY updated_at DESC, id DESC", crate::schema::table(RowKind::OutwardAction));
    if let Some(limit) = held.limit {
        sql.push_str(" LIMIT ?");
        params.push(Sql::Integer(limit as i64));
    }
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(params_from_iter(params.iter()))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let body: String = row.get(0)?;
        let action: OutwardAction = serde_json::from_str(&body)?;
        let name = action.project.as_ref().and_then(|pid| seen.projects.get(pid)).map(|(name, _)| name.clone());
        out.push((action, name));
    }
    Ok(out)
}

/// How many actions `seen` holds as `held` holds them (its limit aside).
fn count(conn: &Connection, seen: &Visible, held: &Held) -> R<usize> {
    let Some((cond, params)) = where_of(seen, held) else { return Ok(0) };
    Ok(ctx::count(conn, RowKind::OutwardAction, &cond, &params)?.max(0) as usize)
}

/// The newest revision of an action `seen` holds: 0 for none.
pub(crate) fn max_rev_seen(conn: &Connection, seen: &Visible) -> R<u64> {
    let Some((cond, params)) = scope_sql(seen) else { return Ok(0) };
    let sql = format!("SELECT COALESCE(MAX(rev), 0) FROM {} WHERE gone = 0 AND {cond}", crate::schema::table(RowKind::OutwardAction));
    let rev: i64 = conn.prepare_cached(&sql)?.query_row(params_from_iter(params.iter()), |row| row.get(0))?;
    Ok(rev.max(0) as u64)
}

/// One action as a list gives it: its fields, its project's name, no
/// revisions.
pub(crate) fn listed(action: &OutwardAction, project_name: Option<&str>) -> Value {
    let mut one = serde_json::to_value(action).unwrap_or(Value::Null);
    if let Value::Object(map) = &mut one {
        map.remove("rev");
        map.remove("created_rev");
        if let Some(name) = project_name {
            map.insert("project_name".into(), json!(name));
        }
    }
    one
}

/// `outward.list`: held in SQL to what the caller sees and to `status`,
/// newest change first. With no `query`, it reads no more than `limit`
/// and counts the rest; with one, every row it may see is matched.
pub(crate) fn list(conn: &Connection, actor: &Actor, a: &OutwardListArgs) -> R<Value> {
    let seen = visible(conn, actor, a.project.as_ref())?;
    let limit = a.limit.unwrap_or(OUTWARD_LIST_DEFAULT).clamp(1, OUTWARD_LIST_MOST) as usize;
    let statuses: Vec<OutwardActionStatus> = a.status.into_iter().collect();
    let query = a.query.as_deref().map(str::trim).unwrap_or_default();
    if query.is_empty() {
        let page = fetch(conn, &seen, &Held { statuses: &statuses, limit: Some(limit), ..Held::default() })?;
        let total = count(conn, &seen, &Held { statuses: &statuses, ..Held::default() })?;
        let listed: Vec<Value> = page.iter().map(|(action, name)| listed(action, name.as_deref())).collect();
        return Ok(json!({ "actions": listed, "total": total }));
    }
    let found: Vec<(OutwardAction, Option<String>)> = fetch(conn, &seen, &Held { statuses: &statuses, ..Held::default() })?
        .into_iter()
        .filter(|(action, name)| action.matches(query, &name.as_deref().into_iter().collect::<Vec<_>>()))
        .collect();
    let total = found.len();
    let listed: Vec<Value> = found.iter().take(limit).map(|(action, name)| listed(action, name.as_deref())).collect();
    Ok(json!({ "actions": listed, "total": total }))
}

/// The newest revision of any outward action there is, seen or not:
/// whether anything changed at all since a revision.
pub(crate) fn max_rev(conn: &Connection) -> R<u64> {
    let rev: i64 = conn.query_row("SELECT COALESCE(MAX(rev), 0) FROM r_outward_action WHERE gone = 0", [], |row| row.get(0))?;
    Ok(rev.max(0) as u64)
}

/// The first action recorded of `kind` whose first reference is `reference`,
/// whoever may see it. Only the rows that may name that reference are read,
/// each by itself: those that hold it as this hub writes it, and those that
/// escape anything, as JSON may write it otherwise only so. SQLite is asked for
/// no JSON of them, as it would fail on a row that is none. One that does not
/// read as an action is passed over where it names no such reference, or says
/// plainly that it is another, and else fails the look, as it may be this one.
pub(crate) fn first_of(conn: &Connection, kind: &str, reference: &str) -> R<Option<OutwardAction>> {
    let sql = format!("SELECT body FROM {} WHERE gone = 0 AND (instr(body, ?) > 0 OR instr(body, '\\') > 0) ORDER BY id", crate::schema::table(RowKind::OutwardAction));
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query([serde_json::to_string(reference)?])?;
    let mut first = None;
    while let Some(row) = rows.next()? {
        let body = row.get_ref(0)?.as_bytes().map_err(rusqlite::Error::from)?;
        match serde_json::from_slice::<OutwardAction>(body) {
            Ok(action) if first.is_none() && action.kind == kind && action.references.first().is_some_and(|said| said == reference) => first = Some(action),
            Ok(_) => {}
            Err(err) if names(&String::from_utf8_lossy(body), reference) && !is_another(body, kind, reference) => return Err(err.into()),
            Err(_) => {}
        }
    }
    Ok(first)
}

/// The rows whose `column` is `value`, each read by itself: one that cannot be
/// read is said in the log and left out, in the way of no other.
fn readable<T: serde::de::DeserializeOwned>(conn: &Connection, kind: RowKind, column: &str, value: &str) -> R<Vec<T>> {
    let sql = format!("SELECT id, body FROM {} WHERE gone = 0 AND {column} = ?", crate::schema::table(kind));
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query([value])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        match serde_json::from_slice(row.get_ref(1)?.as_bytes().map_err(rusqlite::Error::from)?) {
            Ok(read) => out.push(read),
            Err(err) => eprintln!("pill-record: {} {}, whose {column} is {value}, could not be read, and is left out: {err}", kind.as_str(), row.get::<_, String>(0)?),
        }
    }
    Ok(out)
}

/// Every open action, whoever may see it, beside any that cannot be read
/// ([`readable`]).
pub(crate) fn open(conn: &Connection) -> R<Vec<OutwardAction>> {
    readable(conn, RowKind::OutwardAction, "status", OutwardActionStatus::Open.as_str())
}

/// Every ask of `thread`, beside any that cannot be read ([`readable`]).
pub(crate) fn asks_of_thread(conn: &Connection, thread: &ThreadId) -> R<Vec<Ask>> {
    readable(conn, RowKind::Ask, "thread", thread.as_str())
}

/// Whose asks a look for an action's draft reads.
#[derive(Clone, Copy)]
enum AskedBy<'a> {
    Anyone,
    /// This thread, or no thread.
    Only(Option<&'a ThreadId>),
}

/// The asks of `by` that name `action` anywhere, each read by itself, as
/// [`first_of`] reads actions: one that does not name it is passed over, whether
/// or not it could be read.
fn asks_naming(conn: &Connection, action: &OutwardActionId, by: AskedBy) -> R<Vec<serde_json::Result<Ask>>> {
    let mut params = vec![Sql::Text(serde_json::to_string(action.as_str())?)];
    let of_thread = match by {
        AskedBy::Anyone => "",
        AskedBy::Only(thread) => {
            params.push(thread.map_or(Sql::Null, |thread| Sql::Text(thread.to_string())));
            " AND thread IS ?2"
        }
    };
    let sql = format!("SELECT body FROM {} WHERE gone = 0{of_thread} AND (instr(body, ?1) > 0 OR instr(body, '\\') > 0)", crate::schema::table(RowKind::Ask));
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(params_from_iter(params.iter()))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let body = row.get_ref(0)?.as_bytes().map_err(rusqlite::Error::from)?;
        if names(&String::from_utf8_lossy(body), action.as_str()) {
            out.push(serde_json::from_slice(body));
        }
    }
    Ok(out)
}

/// Whether an outward draft `like` that, on an ask of `by`, recorded `action`
/// on its yes: told by the id stamped on its part, which the record alone writes,
/// a fresh one for each yes. So the first ask read whose part is stamped with it
/// says, whether that is `like` or not, and no other is looked at. An ask that
/// names it and cannot be read may be that draft's: with none read that is, the
/// look fails.
fn of_a_draft(conn: &Connection, action: &OutwardActionId, by: AskedBy, like: impl Fn(&PartSpec) -> bool) -> R<bool> {
    let stamped = |spec: &&PartSpec| matches!(spec, PartSpec::OutwardDraft { outward_action_id: Some(id), .. } if id == action);
    let mut unread = None;
    for ask in asks_naming(conn, action, by)? {
        match ask {
            Ok(ask) => {
                let mut drafts = ask.parts.iter().map(|part| &part.spec).filter(stamped).peekable();
                if drafts.peek().is_some() {
                    return Ok(drafts.any(like));
                }
            }
            Err(err) => unread = Some(err),
        }
    }
    unread.map_or(Ok(false), |err| Err(err.into()))
}

/// Whether `action` is an outward draft's, of any channel, on whichever thread
/// ([`of_a_draft`]).
pub(crate) fn is_draft(conn: &Connection, action: &OutwardActionId) -> R<bool> {
    of_a_draft(conn, action, AskedBy::Anyone, |_| true)
}

/// Whether `action` is an email's or an invite's draft's ([`of_a_draft`]). The
/// ask is the action's own thread's, or no thread's as it is none's, so only
/// those are read. A `message` draft is not one: Pill never sends it, the thread
/// that asked does, and says how it went.
pub(crate) fn is_mail_or_invite(conn: &Connection, action: &OutwardAction) -> R<bool> {
    of_a_draft(conn, &action.id, AskedBy::Only(action.thread.as_ref()), |spec| matches!(spec, PartSpec::OutwardDraft { channel: OutwardDraftChannel::Email | OutwardDraftChannel::CalendarInvite, .. }))
}

/// Whether `action` is the draft's, of any channel, that an ask of `thread` says
/// goes through an integration that is `gated` ([`of_a_draft`]).
pub(crate) fn is_gated_draft(conn: &Connection, thread: &ThreadId, action: &OutwardActionId, gated: impl Fn(&str) -> bool) -> R<bool> {
    of_a_draft(conn, action, AskedBy::Only(Some(thread)), |spec| matches!(spec, PartSpec::OutwardDraft { integration_id: Some(integration), .. } if gated(integration)))
}

/// Whether `body`, JSON or not, holds `reference` as a string of its own,
/// however that is escaped.
fn names(body: &str, reference: &str) -> bool {
    // In UTF-16, as JSON escapes: a pair of them may be one character.
    let mut said: Vec<u16> = Vec::with_capacity(body.len());
    let mut rest = body;
    while let Some(at) = rest.find('\\') {
        said.extend(rest[..at].encode_utf16());
        rest = &rest[at + 1..];
        let unit = rest.strip_prefix('u').and_then(|hex| hex.get(..4)).filter(|hex| hex.bytes().all(|b| b.is_ascii_hexdigit()));
        if let Some(unit) = unit.and_then(|hex| u16::from_str_radix(hex, 16).ok()) {
            said.push(unit);
            rest = &rest[5..];
        } else if let Some(escaped) = rest.chars().next() {
            let meant = match escaped {
                'b' => '\u{8}',
                'f' => '\u{c}',
                'n' => '\n',
                'r' => '\r',
                't' => '\t',
                itself => itself,
            };
            said.extend_from_slice(meant.encode_utf16(&mut [0; 2]));
            rest = &rest[escaped.len_utf8()..];
        }
    }
    said.extend(rest.encode_utf16());
    let this: Vec<u16> = format!("\"{reference}\"").encode_utf16().collect();
    said.windows(this.len()).any(|said| said == this)
}

/// Whether a row that does not read as an action says all the same that it is
/// of another kind, or of another first reference. What it leaves out, or says
/// in no way it could have been written, says nothing. Nor does one that says
/// either twice, or is no object, say anything at all.
fn is_another(body: &[u8], kind: &str, reference: &str) -> bool {
    let other = |said: Option<&Value>, this: &str| said.and_then(Value::as_str).is_some_and(|said| said != this);
    serde_json::from_slice::<SaidOnce>(body).is_ok_and(|said| other(said.kind.as_ref(), kind) || other(said.references.as_ref().and_then(|all| all.get(0)), reference))
}

/// What a row says of its kind and its references, each at most once. A
/// [`Value`] would keep the last of two and tell nobody.
#[derive(Default)]
struct SaidOnce {
    kind: Option<Value>,
    references: Option<Value>,
}

impl<'de> Deserialize<'de> for SaidOnce {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Fields;
        impl<'de> Visitor<'de> for Fields {
            type Value = SaidOnce;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("an object that says its kind and its references once")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<SaidOnce, A::Error> {
                let mut said = SaidOnce::default();
                while let Some(field) = map.next_key::<String>()? {
                    let once = match field.as_str() {
                        "kind" => &mut said.kind,
                        "references" => &mut said.references,
                        _ => {
                            map.next_value::<IgnoredAny>()?;
                            continue;
                        }
                    };
                    if once.replace(map.next_value()?).is_some() {
                        return Err(A::Error::custom(format_args!("`{field}` is said twice")));
                    }
                }
                Ok(said)
            }
        }
        deserializer.deserialize_map(Fields)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u8) -> String {
        format!("oac_01ARZ3NDEKTSV4RRFFQ69G5FA{n}")
    }

    fn row(n: u8, kind: &str, references: &[&str]) -> Value {
        json!({
            "id": id(n), "kind": kind, "counterparty": "Example Shop", "references": references, "summary": "An order", "status": "open", "created_at": 1, "updated_at": 1, "rev": 1, "created_rev": 1,
        })
    }

    fn unreadable(mut body: Value) -> Value {
        body["summary"] = json!(7);
        body
    }

    fn keep(conn: &Connection, n: u8, body: &str, gone: bool) {
        conn.execute("INSERT OR REPLACE INTO r_outward_action (id, rev, created_rev, gone, body) VALUES (?1, 1, 1, ?2, ?3)", rusqlite::params![id(n), gone, body]).unwrap();
    }

    fn found(conn: &Connection, reference: &str) -> Result<Option<String>, &'static str> {
        first_of(conn, "payment", reference).map(|action| action.map(|action| action.id.to_string())).map_err(|_| "unread")
    }

    /// One action is found by its kind and its first reference alone. A row
    /// that cannot be read is in the way of no other's look, and of its own
    /// always, whether or not there is one beside it that can be.
    #[test]
    fn an_action_is_found_by_its_reference_beside_rows_that_cannot_be_read() {
        let conn = Connection::open_in_memory().unwrap();
        crate::schema::create_outward_actions(&conn).unwrap();
        let keep = |n: u8, body: &str, gone: bool| keep(&conn, n, body, gone);
        let found = |reference: &str| found(&conn, reference);
        let id = |n: u8| Ok(Some(id(n)));

        assert_eq!(found("lsrq_1"), Ok(None));
        keep(1, &row(1, "payment", &["lsrq_1", "25.00 USD"]).to_string(), true);
        keep(2, &row(2, "email", &["lsrq_1"]).to_string(), false);
        keep(3, &row(3, "payment", &["INV-1", "lsrq_1"]).to_string(), false);
        keep(4, &row(4, "payment", &["lsrq_10"]).to_string(), false);
        assert_eq!(found("lsrq_1"), Ok(None), "gone, of another kind, or of another reference");
        keep(5, &row(5, "payment", &["lsrq_1", "25.00 USD"]).to_string(), false);
        keep(6, &row(6, "payment", &["lsrq_1"]).to_string(), false);
        assert_eq!((found("lsrq_1"), found("lsrq_10")), (id(5), id(4)), "the first recorded");
        keep(7, &row(7, "payment", &["a \"quoted\" \\ é"]).to_string(), false);
        assert_eq!((found("a \"quoted\" \\ é"), found("quoted"), found("")), (id(7), Ok(None), Ok(None)));

        // None of these is that payment, whatever else they are.
        for other in [unreadable(row(8, "booking", &["BK-1"])), unreadable(row(8, "email", &["lsrq_1"])), unreadable(row(8, "payment", &["INV-1", "lsrq_1"]))] {
            keep(8, &other.to_string(), false);
            assert_eq!(found("lsrq_1"), id(5), "{other}");
        }
        keep(8, "{ not JSON", false);
        assert_eq!(found("lsrq_1"), id(5), "nothing in it names that one");

        // Each of these may be.
        let mut no_kind = row(8, "payment", &["lsrq_1"]);
        no_kind.as_object_mut().unwrap().remove("kind");
        let mut one_reference = row(8, "payment", &[]);
        one_reference["references"] = json!("lsrq_1");
        for may_be in [unreadable(row(8, "payment", &["lsrq_1"])).to_string(), no_kind.to_string(), one_reference.to_string(), "{ \"references\": [\"lsrq_1\"".to_owned()] {
            keep(8, &may_be, false);
            assert_eq!((found("lsrq_1"), found("lsrq_10")), (Err("unread"), id(4)), "{may_be}");
        }
        keep(8, &unreadable(row(8, "payment", &["lsrq_1"])).to_string(), true);
        assert_eq!(found("lsrq_1"), id(5), "gone");
    }

    /// JSON says one string in many ways, and an action is found by any of them.
    /// So is one that cannot be read, which is in the way of its own look; what
    /// escapes something else, JSON or not, is in the way of none.
    #[test]
    fn an_action_is_found_by_its_reference_however_that_is_escaped() {
        let conn = Connection::open_in_memory().unwrap();
        crate::schema::create_outward_actions(&conn).unwrap();
        let escaped = |body: Value| body.to_string().replace("\"lsrq_1", "\"\\u006csrq_1");
        let cut = |body: String| body.split_inclusive(']').next().unwrap().to_owned();

        // None of these names it, and most cannot be read.
        let others = [
            "{ not JSON".to_owned(),
            "{ not \\ JSON \\".to_owned(),
            "{ \"summary\": \"a \\\"quoted\\\" \\u00".to_owned(),
            escaped(unreadable(row(8, "payment", &["lsrq_10"]))),
            escaped(unreadable(row(8, "email", &["lsrq_1"]))),
            escaped(unreadable(row(8, "payment", &["INV-1", "lsrq_1"]))),
            escaped(row(8, "email", &["lsrq_1"])),
        ];
        // Each of these may be it.
        let may_be = [
            escaped(unreadable(row(8, "payment", &["lsrq_1"]))),
            escaped(unreadable(row(8, "payment", &["lsrq_1"]))).replace("references", "\\u0072eferences"),
            cut(escaped(json!({ "references": ["lsrq_1"] }))),
            escaped(unreadable(row(8, "payment", &["lsrq_1"]))).replacen('{', "{\"references\":[\"lsrq_other\"],", 1),
            escaped(unreadable(row(8, "payment", &["lsrq_1"]))).replace("\"references\"", "\"references\":[\"\\u006csrq_1\"],\"kind\":\"email\",\"references\""),
        ];
        for beside in [None, Some(id(5))] {
            if beside.is_some() {
                let body = escaped(row(5, "payment", &["lsrq_1", "25.00 USD"]));
                assert!(body.contains("\\u006csrq_1") && !body.contains("lsrq_1\""), "{body}");
                keep(&conn, 5, &body, false);
            }
            for other in &others {
                keep(&conn, 8, other, false);
                assert_eq!(found(&conn, "lsrq_1"), Ok(beside.clone()), "{other}");
            }
            for may_be in &may_be {
                keep(&conn, 8, may_be, false);
                assert_eq!(found(&conn, "lsrq_1"), Err("unread"), "{may_be}");
            }
        }
        conn.execute("UPDATE r_outward_action SET body = x'5cff22' WHERE id = ?1", [id(8)]).unwrap();
        assert_eq!(found(&conn, "lsrq_1"), Ok(Some(id(5))), "no text at all");

        let body = row(8, "payment", &["REF"]).to_string().replace("REF", "\\\"caf\\u00E9\\\" \\ud83d\\ude00 \\/ \\t");
        keep(&conn, 8, &body, false);
        assert_eq!(found(&conn, "\"café\" \u{1f600} / \t"), Ok(Some(id(8))), "{body}");
        keep(&conn, 8, &body.replace("\"An order\"", "7"), false);
        assert_eq!((found(&conn, "\"café\" \u{1f600} / \t"), found(&conn, "lsrq_1")), (Err("unread"), Ok(Some(id(5)))));
    }

    /// The open actions are listed beside any that cannot be read, open or not.
    #[test]
    fn the_open_outward_actions_are_read_beside_rows_that_cannot_be() {
        let conn = Connection::open_in_memory().unwrap();
        crate::schema::create_outward_actions(&conn).unwrap();
        let keep = |n: u8, status: &str, body: String, gone: bool| {
            keep(&conn, n, &body, gone);
            conn.execute("UPDATE r_outward_action SET status = ?2 WHERE id = ?1", [id(n).as_str(), status]).unwrap();
        };
        let mut settled = row(2, "order", &[]);
        settled["status"] = json!("resolved");
        keep(1, "open", row(1, "order", &[]).to_string(), false);
        keep(2, "resolved", settled.to_string(), false);
        keep(3, "resolved", unreadable(settled).to_string(), false);
        keep(4, "open", unreadable(row(4, "order", &[])).to_string(), false);
        keep(5, "open", "{ not \\ JSON".into(), false);
        keep(6, "open", row(6, "order", &[]).to_string(), true);
        keep(7, "open", row(7, "email", &[]).to_string(), false);
        let mut found: Vec<String> = open(&conn).unwrap().into_iter().map(|action| action.id.to_string()).collect();
        found.sort();
        assert_eq!(found, [id(1), id(7)]);
    }

    /// Whether an action is a draft's is told by the drafts' own asks, however
    /// they write it, beside any that cannot be read. One of those that names it
    /// may be its draft's, and is no word that none is.
    #[test]
    fn an_outward_action_is_known_for_a_drafts_beside_asks_that_cannot_be_read() {
        let conn = Connection::open_in_memory().unwrap();
        crate::schema::create(&conn).unwrap();
        let thread = |n: u8| format!("thr_01ARZ3NDEKTSV4RRFFQ69G5FA{n}").parse::<ThreadId>().unwrap();
        let of = |n: u8| id(n).parse::<OutwardActionId>().unwrap();
        let ask = |channel: &str, action: Option<u8>, context: &str| {
            json!({
                "id": "ask_01ARZ3NDEKTSV4RRFFQ69G5FA1", "title": "Send it", "state": "answered", "raised": { "by": { "kind": "hub" }, "at": 1 }, "rev": 1, "created_rev": 1,
                "parts": [{ "id": "p1", "spec": { "kind": "outward_draft", "channel": channel, "to": ["alex@supplier.example"], "subject": "Terms", "body": context, "integration_id": "gmail", "outward_action_id": action.map(id) } }],
            })
        };
        let unread = |mut body: Value| {
            body["title"] = json!(7);
            body.to_string()
        };
        let escaped = |body: String| body.replace("\"oac_", "\"\\u006fac_");
        let keep = |n: u8, on: u8, body: &str, gone: bool| {
            conn.execute("INSERT OR REPLACE INTO r_ask (id, rev, created_rev, gone, body, thread) VALUES (?1, 1, 1, ?2, ?3, ?4)", rusqlite::params![format!("ask_01ARZ3NDEKTSV4RRFFQ69G5FA{n}"), gone, body, thread(on).to_string()]).unwrap();
        };
        let drafts = |n: u8| is_draft(&conn, &of(n)).map_err(|_| "unread");
        // The same through an integration, by the asks of one thread alone.
        let through = |on: u8, n: u8, integration: &str| is_gated_draft(&conn, &thread(on), &of(n), |id| id == integration).map_err(|_| "unread");
        let gated = |on: u8, n: u8| through(on, n, "gmail");

        // None of these is the first's draft, and most cannot be read. Each is JSON
        // all the same, as an index of the asks reads it so.
        let quoted = ask("email", Some(2), &format!("As \"{}\" says", id(1))).to_string();
        let others = [
            json!({ "title": "no ask" }).to_string(),
            json!({ "title": "no\nask" }).to_string(),
            unread(ask("email", None, "Two\nlines")),
            unread(ask("email", Some(2), &format!("As {} says", id(1)))),
            escaped(unread(ask("email", Some(2), "Hi"))),
            quoted.clone(),
        ];
        for other in &others {
            keep(1, 1, other, false);
            assert_eq!((drafts(1), gated(1, 1)), (Ok(false), Ok(false)), "{other}");
        }
        // Each of these may be.
        for may_be in [unread(ask("email", Some(1), "Hi")), escaped(unread(ask("message", Some(1), "Hi"))), unread(serde_json::from_str(&quoted).unwrap()), json!({ "outward_action_id": id(1) }).to_string()] {
            keep(1, 1, &may_be, false);
            assert_eq!((drafts(1), drafts(3), gated(1, 1), gated(2, 1), gated(1, 3)), (Err("unread"), Ok(false), Err("unread"), Ok(false), Ok(false)), "{may_be}");
            keep(1, 1, &may_be, true);
            assert_eq!((drafts(1), gated(1, 1)), (Ok(false), Ok(false)), "gone: {may_be}");
        }
        // It is one's, of any channel, beside whatever cannot be read.
        for other in others.iter().cloned().chain([unread(ask("email", Some(1), "Hi"))]) {
            keep(1, 1, &other, false);
            for channel in ["email", "calendar_invite", "message"] {
                let body = ask(channel, Some(1), "Hi").to_string();
                for body in [body.clone(), escaped(body)] {
                    keep(2, 2, &body, false);
                    assert_eq!((drafts(1), drafts(3), gated(2, 1), gated(2, 2), gated(3, 1)), (Ok(true), Ok(false), Ok(true), Ok(false), Ok(false)), "{body} beside {other}");
                    assert_eq!(through(2, 1, "resend"), Ok(false), "through another: {body}");
                }
            }
        }
    }

    /// The draft an action is of, once read, says what kind it is: an ask that
    /// names the action too and cannot be read is in no way of that, whichever of
    /// them is read first. With none that is stamped with the action, or only one
    /// that is gone, that ask may be the draft's, and the look fails.
    #[test]
    fn a_draft_that_can_be_read_is_told_by_itself_beside_asks_that_cannot_be() {
        let conn = Connection::open_in_memory().unwrap();
        crate::schema::create(&conn).unwrap();
        let thread: ThreadId = "thr_01ARZ3NDEKTSV4RRFFQ69G5FA1".parse().unwrap();
        let mut action = row(1, "email", &[]);
        action["thread"] = json!(thread);
        let action: OutwardAction = serde_json::from_value(action).unwrap();
        let ask = |channel: &str, stamped: bool| {
            json!({
                "id": "ask_01ARZ3NDEKTSV4RRFFQ69G5FA1", "title": "Send it", "state": "answered", "raised": { "by": { "kind": "hub" }, "at": 1 }, "rev": 1, "created_rev": 1,
                "parts": [{ "id": "p1", "spec": { "kind": "outward_draft", "channel": channel, "to": ["alex@supplier.example"], "subject": "Terms", "body": format!("As \"{}\" says", id(1)), "integration_id": "gmail", "outward_action_id": stamped.then(|| id(1)) } }],
            })
        };
        let keep = |n: u8, body: &Value, gone: bool| {
            conn.execute("INSERT OR REPLACE INTO r_ask (id, rev, created_rev, gone, body, thread) VALUES (?1, 1, 1, ?2, ?3, ?4)", rusqlite::params![format!("ask_01ARZ3NDEKTSV4RRFFQ69G5FA{n}"), gone, body.to_string(), thread.to_string()]).unwrap();
        };
        // Whether it is a draft's, an email's or invite's, and one through each integration.
        let told = || {
            let through = |integration: &str| is_gated_draft(&conn, &thread, &action.id, |id| id == integration).map_err(|_| "unread");
            (is_draft(&conn, &action.id).map_err(|_| "unread"), is_mail_or_invite(&conn, &action).map_err(|_| "unread"), through("gmail"), through("resend"))
        };
        let unread = {
            let mut body = ask("email", true);
            body["title"] = json!(7);
            body
        };
        for (draft, beside) in [(2, 3), (3, 2)] {
            keep(beside, &unread, false);
            for (channel, mail) in [("message", false), ("email", true), ("calendar_invite", true)] {
                keep(draft, &ask(channel, true), false);
                assert_eq!(told(), (Ok(true), Ok(mail), Ok(true), Ok(false)), "{channel}, the draft's ask {draft} beside {beside}");
                keep(draft, &ask(channel, true), true);
                assert_eq!(told(), (Err("unread"), Err("unread"), Err("unread"), Err("unread")), "{channel}, gone: {draft} beside {beside}");
                keep(draft, &ask(channel, false), false);
                assert_eq!(told(), (Err("unread"), Err("unread"), Err("unread"), Err("unread")), "{channel}, only named: {draft} beside {beside}");
            }
        }
    }

    /// A thread's asks are listed beside any that cannot be read, and none of
    /// another's, nor one that is gone.
    #[test]
    fn a_threads_asks_are_read_for_outward_actions_beside_rows_that_cannot_be() {
        let conn = Connection::open_in_memory().unwrap();
        crate::schema::create(&conn).unwrap();
        let thread = |n: u8| format!("thr_01ARZ3NDEKTSV4RRFFQ69G5FA{n}").parse::<ThreadId>().unwrap();
        let ask = |n: u8| json!({ "id": format!("ask_01ARZ3NDEKTSV4RRFFQ69G5FA{n}"), "title": "Send it", "state": "answered", "raised": { "by": { "kind": "hub" }, "at": 1 }, "rev": 1, "created_rev": 1, "parts": [] });
        let keep = |n: u8, on: Option<u8>, body: Value, gone: bool| {
            conn.execute("INSERT INTO r_ask (id, rev, created_rev, gone, body, thread) VALUES (?1, 1, 1, ?2, ?3, ?4)", rusqlite::params![format!("ask_01ARZ3NDEKTSV4RRFFQ69G5FA{n}"), gone, body.to_string(), on.map(|on| thread(on).to_string())]).unwrap();
        };
        let mut unread = ask(2);
        unread["title"] = json!(7);
        keep(1, Some(1), ask(1), false);
        keep(2, Some(1), unread, false);
        keep(3, Some(1), json!({ "title": "no ask" }), false);
        keep(4, Some(1), ask(4), true);
        keep(5, Some(2), ask(5), false);
        keep(6, None, ask(6), false);
        keep(7, Some(1), ask(7), false);
        let of = |n: u8| {
            let mut found: Vec<String> = asks_of_thread(&conn, &thread(n)).unwrap().into_iter().map(|ask| ask.id.to_string()).collect();
            found.sort();
            found
        };
        let ids = |ns: &[u8]| ns.iter().map(|n| format!("ask_01ARZ3NDEKTSV4RRFFQ69G5FA{n}")).collect::<Vec<_>>();
        assert_eq!((of(1), of(2), of(3)), (ids(&[1, 7]), ids(&[5]), ids(&[])));
    }

    /// A row that says twice what it is, or of what, says neither: it is in the
    /// way of a look for any it names, whichever it says last, and whether or not
    /// there is one beside it that can be read. What else it says twice is no
    /// doubt of that.
    #[test]
    fn a_row_that_says_twice_what_it_is_is_no_other_action() {
        let conn = Connection::open_in_memory().unwrap();
        crate::schema::create_outward_actions(&conn).unwrap();
        let first = |body: Value, said: &str| body.to_string().replacen('{', &format!("{{{said},"), 1);
        let last = |body: Value, said: &str| format!("{},{said}}}", body.to_string().strip_suffix('}').unwrap());
        let (of_another, an_email, it) = (|| row(8, "payment", &["lsrq_other"]), || row(8, "email", &["lsrq_1"]), || row(8, "payment", &["lsrq_1"]));
        let (names_it, a_payment) = ("\"references\":[\"lsrq_1\"]", "\"kind\":\"payment\"");
        let twice = [
            first(of_another(), names_it),
            last(of_another(), names_it),
            first(an_email(), a_payment),
            last(an_email(), a_payment),
            first(an_email(), "\"\\u006bind\":\"payment\""),
            first(it(), names_it),
            last(it(), a_payment),
            // Of another kind too, but it is not to be trusted with that.
            first(row(8, "email", &["lsrq_other"]), names_it),
        ];
        let others = [first(of_another(), "\"counterparty\":\"lsrq_1\""), last(an_email(), "\"summary\":\"Another\""), first(row(8, "booking", &["BK-1"]), "\"kind\":\"payment\"")];
        for beside in [None, Some(id(5))] {
            if beside.is_some() {
                keep(&conn, 5, &row(5, "payment", &["lsrq_1"]).to_string(), false);
            }
            for twice in &twice {
                keep(&conn, 8, twice, false);
                assert_eq!(found(&conn, "lsrq_1"), Err("unread"), "{twice}");
            }
            for other in &others {
                keep(&conn, 8, other, false);
                assert_eq!(found(&conn, "lsrq_1"), Ok(beside.clone()), "{other}");
            }
        }
    }
}
